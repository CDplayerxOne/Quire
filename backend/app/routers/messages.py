from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import desc, select

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..db.models import Chat, Message, Workspace
from ..services import api_keys
from ..services.api_keys import KeyBox, KeyNotSavedError, UndecryptableKeyError, get_key_box
from ..services.claude import ClaudeClientFactory, get_claude_client_factory
from ..services.RAG import reply_events

router = APIRouter(tags=["messages"])


@router.get("/messages", response_model=dict)
def get_messages(
    session: SessionDep,
    user_id: Annotated[int, Depends(get_current_user_id)],
    chat_id: UUID,
    workspace_id: UUID,
    before: UUID | None = None,
    limit: int = Query(default=50, le=100),
):
    """
    Retrieve most recent messages for a specific chat session.

    Args:
        session (SessionDep): The database session.
        user_id (int): The ID of the current user.
        chat_id (UUID): The ID of the chat.
        workspace_id (UUID): The ID of the workspace.
        before (str): The timestamp of the last message to include.
        limit (int): The maximum number of messages to retrieve.

    Returns:
        dict: A dictionary containing the retrieved messages, a flag indicating if there are more messages,
        and the ID of the last message.
    """
    chat = session.exec(
        select(Chat)
        .join(Workspace)
        .where(Chat.public_id == chat_id, Workspace.public_id == workspace_id)
    ).first()
    if chat is None or chat.id is None:
        raise HTTPException(status_code=404, detail="Chat not found")

    workspace = session.exec(
        select(Workspace).where(
            Workspace.public_id == workspace_id,
            Workspace.user_id == user_id,
        )
    ).first()
    if workspace is None:
        raise HTTPException(status_code=403, detail="Not authorized")

    query = (
        select(Message)
        .where(Message.chat_id == chat.id)
        .order_by(desc(Message.created_at))
        .limit(limit + 1)
    )

    if before is not None:
        before_message = session.exec(
            select(Message).where(
                Message.public_id == before,
                Message.chat_id == chat.id,
            )
        ).first()
        if before_message is not None:
            query = query.where(Message.created_at < before_message.created_at)

    messages = session.exec(query).all()
    return {
        "messages": [
            {
                "id": str(message.public_id),
                "role": message.role,
                "content": message.content,
                "created_at": message.created_at,
            }
            for message in messages[:limit]
        ],
        "has_more": len(messages) > limit,
        "last_message_id": (
            str(messages[limit - 1].public_id)
            if len(messages) >= limit
            else str(messages[-1].public_id)
            if messages
            else None
        ),
    }


NO_KEY_DETAIL = "Add your Claude API key in settings to use AI."


class MessageRequest(BaseModel):
    chat_id: UUID
    prompt: str
    role: str = "user"
    context: bool = True
    workspace_id: UUID


@router.post("/messages", response_class=StreamingResponse)
def handle_message(
    session: SessionDep,
    user_id: Annotated[int, Depends(get_current_user_id)],
    message_request: MessageRequest,
    box: Annotated[KeyBox, Depends(get_key_box)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
) -> StreamingResponse:
    """Stream Claude's reply to a prompt in one of the user's chats, as server-sent events.

    Unnamed events carry the reply's text; the stream ends with a `close` event
    (the stored messages' ids) or an `error` event (copy for the user). The
    user's own key is loaded before streaming starts, so a missing or
    unreadable key is a 409, not an event.
    """
    workspace = session.exec(
        select(Workspace).where(
            Workspace.public_id == message_request.workspace_id,
            Workspace.user_id == user_id,
        )
    ).first()
    if workspace is None or workspace.id is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    # The chat must be in that workspace: a chat id alone would let anyone who
    # learns another user's chat id read its history through the reply.
    chat = session.exec(
        select(Chat).where(
            Chat.public_id == message_request.chat_id,
            Chat.workspace_id == workspace.id,
        )
    ).first()
    if chat is None or chat.id is None:
        raise HTTPException(status_code=404, detail="Chat not found")

    try:
        api_key = api_keys.load_key(session, box, user_id, api_keys.ANTHROPIC)
    except KeyNotSavedError:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=NO_KEY_DETAIL) from None
    except UndecryptableKeyError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(error)) from None

    events = reply_events(
        make_client,
        api_key,
        message_request.prompt,
        chat.id,
        message_request.role,
        message_request.context,
        workspace.id,
    )
    return StreamingResponse(events, media_type="text/event-stream")
