"""Compose: propose changes to a doc, then accept or reject them (SPEC §3).

Logic lives in app/services/compose.py.
"""

import uuid
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..schemas.compose import (
    AcceptChange,
    AcceptResponse,
    ComposeRequest,
    ComposeResponse,
    ComposeSessionDetail,
    ProposedChangeRead,
)
from ..services import compose, compose_events, docs
from ..services.api_keys import KeyBox, KeyNotSavedError, UndecryptableKeyError, get_key_box
from ..services.claude import ClaudeClientFactory, ClaudeError, get_claude_client_factory
from ..services.stacks_index import get_embedding_transport
from ..services.workspace_access import (
    ComposeSessionNotFoundError,
    DocNotFoundError,
    ProposedChangeNotFoundError,
    StacksSourceNotFoundError,
    owned_compose_session,
    owned_doc,
    owned_proposed_change,
)
from .docs import STALE_DETAIL

router = APIRouter(tags=["compose"])

UserId = Annotated[int, Depends(get_current_user_id)]
# Voyage's transport, for Stacks search; tests replace it.
EmbeddingTransport = Annotated[httpx.BaseTransport | None, Depends(get_embedding_transport)]

NO_KEY_DETAIL = "Add your Claude API key in settings to use AI."
DOC_NOT_FOUND = "Doc not found"
SESSION_NOT_FOUND = "Compose session not found"
CHANGE_NOT_FOUND = "Change not found"


def _compose_http_error(error: Exception) -> HTTPException:
    """The HTTP error for a Compose request that failed before or while it ran."""
    if isinstance(error, DocNotFoundError):
        return HTTPException(status.HTTP_404_NOT_FOUND, DOC_NOT_FOUND)
    if isinstance(error, StacksSourceNotFoundError):
        return HTTPException(status.HTTP_404_NOT_FOUND, "Source not found")
    if isinstance(error, ComposeSessionNotFoundError):
        return HTTPException(status.HTTP_404_NOT_FOUND, SESSION_NOT_FOUND)
    if isinstance(error, (compose.SourcesTooLongError, compose.DocTooLongError)):
        return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error))
    if isinstance(error, KeyNotSavedError):
        return HTTPException(status.HTTP_409_CONFLICT, NO_KEY_DETAIL)
    if isinstance(error, UndecryptableKeyError):
        return HTTPException(status.HTTP_409_CONFLICT, str(error))
    if isinstance(error, ClaudeError):
        # Fixed copy, safe to show; never the API's own message.
        return HTTPException(status.HTTP_502_BAD_GATEWAY, error.message)
    raise error


_COMPOSE_ERRORS = (
    DocNotFoundError,
    StacksSourceNotFoundError,
    ComposeSessionNotFoundError,
    compose.SourcesTooLongError,
    compose.DocTooLongError,
    KeyNotSavedError,
    UndecryptableKeyError,
    ClaudeError,
)


@router.post(
    "/docs/{doc_id}/compose",
    response_model=ComposeResponse,
    status_code=status.HTTP_201_CREATED,
)
def propose_changes(
    doc_id: uuid.UUID,
    body: ComposeRequest,
    session: SessionDep,
    user_id: UserId,
    box: Annotated[KeyBox, Depends(get_key_box)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
    transport: EmbeddingTransport,
) -> ComposeResponse:
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        return compose.propose(session, box, make_client, user_id, doc, workspace, body, transport)
    except _COMPOSE_ERRORS as error:
        raise _compose_http_error(error) from None


@router.post(
    "/docs/{doc_id}/compose/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}}},
)
def stream_changes(
    doc_id: uuid.UUID,
    body: ComposeRequest,
    session: SessionDep,
    user_id: UserId,
    box: Annotated[KeyBox, Depends(get_key_box)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
    transport: EmbeddingTransport,
) -> StreamingResponse:
    """Compose as server-sent events: checks fail as plain HTTP, then progress and the result."""
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        prepared = compose.prepare(session, box, user_id, doc, workspace, body, transport)
    except _COMPOSE_ERRORS as error:
        raise _compose_http_error(error) from None
    # The request's session would otherwise hold a pooled connection for the
    # stream's minutes. The worker opens its own session to store the result.
    session.close()
    return StreamingResponse(
        compose_events.events(make_client, prepared),
        media_type="text/event-stream",
        headers={"cache-control": "no-store", "x-accel-buffering": "no"},
    )


@router.get("/compose/sessions/{session_id}", response_model=ComposeSessionDetail)
def read_session(
    session_id: uuid.UUID, session: SessionDep, user_id: UserId
) -> ComposeSessionDetail:
    try:
        compose_session = owned_compose_session(session, user_id, session_id)
    except ComposeSessionNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, SESSION_NOT_FOUND) from None
    return compose.read_session(session, compose_session)


@router.post("/compose/changes/{change_id}/accept", response_model=AcceptResponse)
def accept_change(
    change_id: uuid.UUID, body: AcceptChange, session: SessionDep, user_id: UserId
) -> AcceptResponse:
    try:
        change, doc, workspace = owned_proposed_change(session, user_id, change_id, for_update=True)
        return compose.accept(session, change, doc, workspace, body.revision)
    except ProposedChangeNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, CHANGE_NOT_FOUND) from None
    except DocNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, DOC_NOT_FOUND) from None
    except docs.StaleRevisionError:
        raise HTTPException(status.HTTP_409_CONFLICT, STALE_DETAIL) from None
    except (compose.ChangeAlreadyDecidedError, compose.ChangeNoLongerFitsError) as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None


@router.post("/compose/changes/{change_id}/reject", response_model=ProposedChangeRead)
def reject_change(change_id: uuid.UUID, session: SessionDep, user_id: UserId) -> ProposedChangeRead:
    try:
        change, doc, _ = owned_proposed_change(session, user_id, change_id, for_update=True)
        return compose.reject(session, change, doc)
    except ProposedChangeNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, CHANGE_NOT_FOUND) from None
    except compose.ChangeAlreadyDecidedError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None
