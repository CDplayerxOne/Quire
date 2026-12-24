"""Ask: answer questions about a doc in a temporary margin thread (SPEC §3).

Read-only: nothing is stored. Logic lives in app/services/ask.py.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..schemas.ask import AskRequest
from ..services import ask, ask_events, compose
from ..services.api_keys import KeyBox, KeyNotSavedError, UndecryptableKeyError, get_key_box
from ..services.claude import ClaudeClientFactory, get_claude_client_factory
from ..services.workspace_access import DocNotFoundError, StacksSourceNotFoundError, owned_doc
from .compose import DOC_NOT_FOUND, NO_KEY_DETAIL

router = APIRouter(tags=["ask"])

UserId = Annotated[int, Depends(get_current_user_id)]

_ASK_ERRORS = (
    DocNotFoundError,
    StacksSourceNotFoundError,
    compose.SourcesTooLongError,
    compose.DocTooLongError,
    ask.QuoteGoneError,
    ask.QuoteNotTextError,
    KeyNotSavedError,
    UndecryptableKeyError,
)


def _ask_http_error(error: Exception) -> HTTPException:
    """The HTTP error for an Ask request that failed its checks."""
    if isinstance(error, DocNotFoundError):
        return HTTPException(status.HTTP_404_NOT_FOUND, DOC_NOT_FOUND)
    if isinstance(error, StacksSourceNotFoundError):
        return HTTPException(status.HTTP_404_NOT_FOUND, "Source not found")
    if isinstance(
        error, (compose.SourcesTooLongError, compose.DocTooLongError, ask.QuoteNotTextError)
    ):
        return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error))
    if isinstance(error, ask.QuoteGoneError):
        return HTTPException(status.HTTP_409_CONFLICT, str(error))
    if isinstance(error, KeyNotSavedError):
        return HTTPException(status.HTTP_409_CONFLICT, NO_KEY_DETAIL)
    if isinstance(error, UndecryptableKeyError):
        return HTTPException(status.HTTP_409_CONFLICT, str(error))
    raise error


@router.post(
    "/docs/{doc_id}/ask/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}}},
)
def stream_answer(
    doc_id: uuid.UUID,
    body: AskRequest,
    session: SessionDep,
    user_id: UserId,
    box: Annotated[KeyBox, Depends(get_key_box)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
) -> StreamingResponse:
    """Ask as server-sent events: checks fail as plain HTTP, then progress, text and the answer."""
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        prepared = ask.prepare(session, box, user_id, doc, workspace, body)
    except _ASK_ERRORS as error:
        raise _ask_http_error(error) from None
    # The request's session would otherwise hold a pooled connection for the
    # whole answer. Ask's worker needs no database at all.
    session.close()
    return StreamingResponse(
        ask_events.events(make_client, prepared),
        media_type="text/event-stream",
        headers={"cache-control": "no-store", "x-accel-buffering": "no"},
    )
