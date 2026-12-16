"""Signed-in users with workspaces and chats, for integration tests of the chat endpoints.

Rows are made directly in the database. Each test tags its users' emails, and
`remove_tagged` deletes everything they own afterwards (messages, chats,
workspaces, users; saved keys go with the user).
"""

import uuid

from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, col, delete, select

from app.db.models import Chat, Message, User, Workspace

from .auth_helpers import SigningKey


def auth(signing_key: SigningKey, tag: str, who: str = "ada") -> dict[str, str]:
    token = signing_key.token(sub=f"ba-{who}-{tag}", email=f"{who}-{tag}@example.com")
    return {"Authorization": f"Bearer {token}"}


def sign_in(client: TestClient, headers: dict[str, str]) -> int:
    """Signs in once, which creates the backend user, and returns its id."""
    response = client.get("/me", headers=headers)
    assert response.status_code == 200, response.text
    user_id: int = response.json()["id"]
    return user_id


def make_workspace(engine: Engine, user_id: int, name: str = "Research") -> Workspace:
    with Session(engine) as session:
        workspace = Workspace(user_id=user_id, name=name)
        session.add(workspace)
        session.commit()
        session.refresh(workspace)
        return workspace


def make_chat(engine: Engine, workspace: Workspace, name: str = "New chat") -> Chat:
    assert workspace.id is not None
    with Session(engine) as session:
        chat = Chat(workspace_id=workspace.id, name=name)
        session.add(chat)
        session.commit()
        session.refresh(chat)
        return chat


def add_message(engine: Engine, chat: Chat, role: str, content: str) -> None:
    assert chat.id is not None
    with Session(engine) as session:
        session.add(Message(chat_id=chat.id, role=role, content=content))
        session.commit()


def messages_in(engine: Engine, chat: Chat) -> list[tuple[str, str]]:
    with Session(engine) as session:
        rows = session.exec(
            select(Message).where(Message.chat_id == chat.id).order_by(col(Message.id))
        ).all()
        return [(row.role, row.content) for row in rows]


def chat_name(engine: Engine, chat_id: uuid.UUID | str) -> str:
    with Session(engine) as session:
        chat = session.exec(select(Chat).where(Chat.public_id == uuid.UUID(str(chat_id)))).one()
        return chat.name


def remove_tagged(engine: Engine, tag: str) -> None:
    with Session(engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{tag}%"))
        workspace_ids = select(Workspace.id).where(col(Workspace.user_id).in_(user_ids))
        chat_ids = select(Chat.id).where(col(Chat.workspace_id).in_(workspace_ids))
        session.exec(delete(Message).where(col(Message.chat_id).in_(chat_ids)))
        session.exec(delete(Chat).where(col(Chat.id).in_(chat_ids)))
        session.exec(delete(Workspace).where(col(Workspace.id).in_(workspace_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{tag}%")))
        session.commit()
