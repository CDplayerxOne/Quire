"""Ask: answer questions about a doc in a temporary margin thread (SPEC §3).

Read-only: nothing is stored. Logic lives in app/services/ask.py. Promote is
the one write: it proposes an answer as a Compose change (app/services/compose.py).
"""

import uuid
from collections.abc import Iterator
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..schemas.ask import AskRequest, PromoteRequest
from ..schemas.compose import ComposeResponse
from ..services import ask, ask_events, compose
from ..services.api_keys import KeyBox, KeyNotSavedError, UndecryptableKeyError, get_key_box
from ..services.claude import ClaudeClientFactory, get_claude_client_factory
from ..services.stacks_index import get_embedding_transport
from ..services.workspace_access import DocNotFoundError, StacksSourceNotFoundError, owned_doc
from .compose import DOC_NOT_FOUND, NO_KEY_DETAIL

router = APIRouter(tags=["ask"])

UserId = Annotated[int, Depends(get_current_user_id)]
# Voyage's transport, for Stacks search; tests replace it.
EmbeddingTransport = Annotated[httpx.BaseTransport | None, Depends(get_embedding_transport)]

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


class _ClosingStreamingResponse(StreamingResponse):
    """A stream that closes its generator when the response ends, however it ends.

    Starlette stops iterating a sync generator when the reader disconnects but
    doesn't close it, so its `finally` (which stops Ask's Claude call) would
    wait for garbage collection. Once __call__ returns, no thread is running
    the generator, so closing it here is safe.
    """

    def __init__(self, content: Iterator[str], **kwargs: object) -> None:
        super().__init__(content, **kwargs)  # type: ignore[arg-type]
        self._events = content

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            close = getattr(self._events, "close", None)
            if close is not None:
                close()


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
    transport: EmbeddingTransport,
) -> StreamingResponse:
    """Ask as server-sent events: checks fail as plain HTTP, then progress, text and the answer."""
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        prepared = ask.prepare(session, box, user_id, doc, workspace, body, transport)
    except _ASK_ERRORS as error:
        raise _ask_http_error(error) from None
    # The request's session would otherwise hold a pooled connection for the
    # whole answer. Ask's worker needs no database at all.
    session.close()
    return _ClosingStreamingResponse(
        ask_events.events(make_client, prepared),
        media_type="text/event-stream",
        headers={"cache-control": "no-store", "x-accel-buffering": "no"},
    )


@router.post(
    "/docs/{doc_id}/ask/promote",
    response_model=ComposeResponse,
    status_code=status.HTTP_201_CREATED,
)
def promote_answer(
    doc_id: uuid.UUID, body: PromoteRequest, session: SessionDep, user_id: UserId
) -> ComposeResponse:
    """Propose an answer as a new quote block in the doc, reviewed like any Compose change."""
    try:
        doc, workspace = owned_doc(session, user_id, doc_id)
        return compose.promote(session, user_id, doc, workspace, body)
    except DocNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, DOC_NOT_FOUND) from None
    except compose.PromoteTargetGoneError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None
