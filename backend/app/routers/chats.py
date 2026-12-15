from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import desc, select

from ..auth import get_current_user_id
from ..db.database import SessionDep
from ..db.models import Chat, Workspace
from ..services.api_keys import KeyBox, get_key_box_if_configured
from ..services.claude import ClaudeClientFactory, get_claude_client_factory
from ..services.RAG import generate_chat_title

router = APIRouter(tags=["chats"])


# test of get_related_chunks function
@router.get("/chats/{workspace_id}/test", response_model=dict)
def get_related_chunks_endpoint(workspace_id: int, query: str, top_k: int = 5):
    from ..services.RAG import get_related_chunks

    chunks = get_related_chunks(query, workspace_id, top_k)
    return {"chunks": [chunk.content for chunk in chunks]}


@router.get("/chats/{workspace_id}", response_model=dict)
def get_chats(
    workspace_id: str,
    session: SessionDep,
    user_id: Annotated[int, Depends(get_current_user_id)],
):
    try:
        workspace = session.exec(
            select(Workspace).where(Workspace.public_id == workspace_id)
        ).first()

        if not workspace:
            return {"error": "Workspace not found"}

        if workspace.user_id != user_id:
            return {"error": "You do not have permission to view chats in this workspace"}

        chats = session.exec(
            select(Chat).where(Chat.workspace_id == workspace.id).order_by(desc(Chat.created_at))
        ).all()

        return {"chats": [{"id": chat.public_id, "name": chat.name} for chat in chats]}
    except Exception as e:
        return {"error": str(e)}


class ChatCreateRequest(BaseModel):
    name: str
    prompt: str | None = None


@router.post("/chats/{workspace_id}", response_model=dict)
async def create_chat(
    chat_data: ChatCreateRequest,
    workspace_id: UUID,
    session: SessionDep,
    user_id: Annotated[int, Depends(get_current_user_id)],
    background_tasks: BackgroundTasks,
    box: Annotated[KeyBox | None, Depends(get_key_box_if_configured)],
    make_client: Annotated[ClaudeClientFactory, Depends(get_claude_client_factory)],
):
    workspace = session.exec(
        select(Workspace).where(
            Workspace.public_id == workspace_id,
            Workspace.user_id == user_id,
        )
    ).first()

    if workspace is None or workspace.id is None:
        raise HTTPException(status_code=404, detail="Workspace not found")

    chat = Chat(workspace_id=workspace.id, name=chat_data.name)
    session.add(chat)
    session.commit()
    session.refresh(chat)

    if chat.id is None or chat.public_id is None:
        raise HTTPException(status_code=500, detail="Failed to create chat")

    if chat_data.prompt:
        # Titled with the user's own key, if they saved one; otherwise the name stays.
        background_tasks.add_task(
            generate_chat_title, chat.id, user_id, chat_data.prompt, box, make_client
        )

    return {
        "chat_id": str(chat.public_id),
        "name": chat.name,
        "workspace_id": str(workspace.public_id),
    }
