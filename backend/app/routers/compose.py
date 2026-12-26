"""Compose: propose changes to a doc, then accept or reject them (SPEC §3).

Logic lives in app/services/compose.py.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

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
from ..services import compose, docs
from ..services.api_keys import KeyBox, KeyNotSavedError, UndecryptableKeyError, get_key_box
from ..services.claude import ClaudeClientFactory, ClaudeError, get_claude_client_factory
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

NO_KEY_DETAIL = "Add your Claude API key in settings to use AI."
DOC_NOT_FOUND = "Doc not found"
SESSION_NOT_FOUND = "Compose session not found"
CHANGE_NOT_FOUND = "Change not found"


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
) -> ComposeResponse:
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        return compose.propose(session, box, make_client, user_id, doc, workspace, body)
    except DocNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, DOC_NOT_FOUND) from None
    except StacksSourceNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Source not found") from None
    except ComposeSessionNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, SESSION_NOT_FOUND) from None
    except compose.SourcesTooLongError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    except KeyNotSavedError:
        raise HTTPException(status.HTTP_409_CONFLICT, NO_KEY_DETAIL) from None
    except UndecryptableKeyError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None
    except ClaudeError as error:
        # Fixed copy, safe to show; never the API's own message.
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, error.message) from None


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
