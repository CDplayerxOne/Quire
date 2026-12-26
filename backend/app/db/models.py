import uuid
from datetime import datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Field, Index, Relationship, SQLModel

from ..services.stacks_embeddings import DIMENSIONS


class UserBase(SQLModel):
    email: str
    username: str | None = None
    created_at: str | None = None


class UserCreate(UserBase):
    pass


class User(UserBase, table=True):
    id: int | None = Field(default=None, primary_key=True, index=True)
    # Better Auth's user id (the token's sub). Null only for rows from before
    # Better Auth; those are linked by verified email on first sign-in.
    auth_user_id: str | None = Field(default=None, unique=True, index=True)
    email: str = Field(unique=True, index=True)
    username: str | None = Field(default=None, index=True)
    created_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    workspaces: list["Workspace"] = Relationship(back_populates="user")


class UserApiKey(SQLModel, table=True):
    """A user's own key for an AI provider, encrypted (see app/services/api_keys.py)."""

    __tablename__ = "user_api_key"  # type: ignore[assignment]
    __table_args__ = (
        UniqueConstraint("user_id", "provider", name="uq_user_api_key_user_id_provider"),
    )

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(
        sa_column=Column(Integer, ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    )
    provider: str
    # Fernet token of the key. Never the key itself.
    ciphertext: str = Field(sa_column=Column(Text, nullable=False))
    # Shown so people can tell which key is saved.
    last_four: str
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
    updated_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )


class WorkspaceBase(SQLModel):
    name: str


class WorkspaceCreate(WorkspaceBase):
    pass


class Workspace(WorkspaceBase, table=True):
    id: int | None = Field(default=None, primary_key=True, index=True)
    public_id: uuid.UUID | None = Field(default_factory=uuid.uuid4, unique=True, index=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    name: str = Field(index=True)
    created_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    updated_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    user: User = Relationship(back_populates="workspaces")
    files: list["File"] = Relationship(back_populates="workspace")
    chunks: list["Chunk"] = Relationship(back_populates="workspace")
    chats: list["Chat"] = Relationship(back_populates="workspace")


class FileBase(SQLModel):
    filename: str
    file_type: str


class FileCreate(FileBase):
    pass


class File(FileBase, table=True):
    id: int | None = Field(default=None, primary_key=True, index=True)
    public_id: uuid.UUID | None = Field(default_factory=uuid.uuid4, unique=True, index=True)
    workspace_id: int | None = Field(default=None, foreign_key="workspace.id", index=True)
    filename: str = Field(index=True)
    file_type: str = Field(index=True)
    created_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    updated_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    workspace: Workspace = Relationship(back_populates="files")
    chunks: list["Chunk"] = Relationship(back_populates="file")


class Chunk(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True, index=True)
    file_id: int | None = Field(default=None, foreign_key="file.id", index=True)
    workspace_id: int | None = Field(default=None, foreign_key="workspace.id", index=True)
    content: str
    page_number: int
    embedding: list[float] = Field(sa_column=Column(Vector(768)))
    created_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    file: File = Relationship(back_populates="chunks")
    workspace: Workspace = Relationship(back_populates="chunks")
    __table_args__ = (
        Index(
            "hnsw_idx_on_embeddings",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )


class ChatBase(SQLModel):
    workspace_id: int
    name: str
    created_at: str | None


class ChatCreate(ChatBase):
    pass


class Chat(ChatBase, table=True):
    id: int | None = Field(default=None, primary_key=True, index=True)
    workspace_id: int = Field(foreign_key="workspace.id", index=True)
    public_id: uuid.UUID | None = Field(default_factory=uuid.uuid4, unique=True, index=True)
    name: str = Field(index=True)
    created_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    updated_at: str | None = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    workspace: Workspace = Relationship(back_populates="chats")
    messages: list["Message"] = Relationship(back_populates="chat")


class MessageBase(SQLModel):
    chat_id: int
    role: str
    content: str


class MessageCreate(MessageBase):
    pass


class Message(MessageBase, table=True):
    id: int = Field(default=None, primary_key=True, index=True)
    public_id: uuid.UUID | None = Field(default_factory=uuid.uuid4, unique=True, index=True)
    chat_id: int = Field(foreign_key="chat.id", index=True)
    role: str = Field(index=True)
    content: str
    created_at: str = Field(default_factory=lambda: datetime.now().isoformat(), index=True)
    chat: Chat = Relationship(back_populates="messages")


class Doc(SQLModel, table=True):
    """A doc: an ordered list of blocks, stored as JSON (SPEC §10, doc storage).

    `blocks` holds what app/schemas/docs.py validated, dumped to JSON. Replace
    the list rather than changing it in place, or SQLAlchemy won't see the change.
    """

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    # No Workspace.docs relationship: the database deletes a workspace's docs.
    workspace_id: int = Field(
        sa_column=Column(Integer, ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False)
    )
    title: str
    blocks: list[dict[str, Any]] = Field(
        default_factory=list,
        sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    )
    # Goes up by one on every change; a PATCH that names an older one is refused.
    revision: int = Field(default=1, sa_column_kwargs={"server_default": text("1")})
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
    updated_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )

    __table_args__ = (Index("ix_doc_workspace_id_updated_at", "workspace_id", "updated_at"),)


class StacksSource(SQLModel, table=True):
    """A source in a workspace's Stacks. Pasted text or an imported PDF text snapshot.

    Every later kind (URL, repo) becomes text after extraction, then is
    split into StacksChunks the same way (app/services/stacks_chunks.py).
    """

    __tablename__ = "stacks_source"  # type: ignore[assignment]
    __table_args__ = (
        Index("ix_stacks_source_workspace_id_updated_at", "workspace_id", "updated_at"),
        CheckConstraint(
            "index_status IN ('pending', 'indexed', 'failed')",
            name="ck_stacks_source_index_status",
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    # No Workspace relationship: the database deletes a workspace's sources.
    workspace_id: int = Field(
        sa_column=Column(Integer, ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False)
    )
    kind: str
    title: str
    # Normalized (see normalize_source_text); chunk offsets point into it.
    text: str = Field(sa_column=Column(Text, nullable=False))
    # sha256 hex of `text`.
    content_hash: str = Field(max_length=64)
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
    updated_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
    # Search readiness (app/services/stacks_index.py): pending, indexed or failed.
    index_status: str = Field(
        default="pending",
        sa_column=Column(String, nullable=False, server_default="pending"),
    )
    # Fixed, user-facing copy for failed; never an exception or provider text.
    index_error: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    indexed_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )


class StacksChunk(SQLModel, table=True):
    """A slice of a source's text, `text[start:end]` in code points, with its hash.

    A row keeps its public_id while its text is unchanged, even when an edit
    elsewhere moves it, so built content can keep pointing at it.
    """

    __tablename__ = "stacks_chunk"  # type: ignore[assignment]
    __table_args__ = (
        UniqueConstraint("source_id", "position", name="uq_stacks_chunk_source_id_position"),
        Index(
            "ix_stacks_chunk_embedding",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    source_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("stacks_source.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    position: int
    start: int
    end: int
    text: str = Field(sa_column=Column(Text, nullable=False))
    content_hash: str = Field(max_length=64, index=True)
    # Null until indexed. A vector only counts for search if embedding_model is
    # the current model (app/services/stacks_embeddings.py); others are redone.
    embedding: list[float] | None = Field(
        default=None, sa_column=Column(Vector(DIMENSIONS), nullable=True)
    )
    embedding_model: str | None = Field(default=None, max_length=64)


class ComposeSession(SQLModel, table=True):
    """One run of prompts in a doc's Compose panel (SPEC §3).

    Each prompt stands alone with the current doc ("the doc is the memory"),
    so a session only groups the ProposedChanges its prompts produced.
    """

    __tablename__ = "compose_session"  # type: ignore[assignment]

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    # No relationships: the database deletes sessions with their workspace, doc or user.
    workspace_id: int = Field(
        sa_column=Column(Integer, ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False)
    )
    doc_id: int = Field(
        sa_column=Column(
            Integer, ForeignKey("doc.id", ondelete="CASCADE"), nullable=False, index=True
        )
    )
    user_id: int = Field(
        sa_column=Column(Integer, ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
    updated_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )


class ProposedChange(SQLModel, table=True):
    """A change Compose proposed to a doc. The doc changes only when one is accepted.

    `change` holds what app/schemas/compose.py validated for its kind, dumped
    to JSON. `sources` records each picked source's public id and content hash
    when the change was proposed.
    """

    __tablename__ = "proposed_change"  # type: ignore[assignment]
    __table_args__ = (
        UniqueConstraint("session_id", "position", name="uq_proposed_change_session_id_position"),
        CheckConstraint(
            "kind IN ('edit_text', 'insert_block', 'delete_block')",
            name="ck_proposed_change_kind",
        ),
        CheckConstraint(
            "status IN ('proposed', 'accepted', 'rejected')",
            name="ck_proposed_change_status",
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    session_id: int = Field(
        sa_column=Column(
            Integer, ForeignKey("compose_session.id", ondelete="CASCADE"), nullable=False
        )
    )
    doc_id: int = Field(
        sa_column=Column(
            Integer, ForeignKey("doc.id", ondelete="CASCADE"), nullable=False, index=True
        )
    )
    # Order within the session, from 0; later prompts continue the count.
    position: int
    kind: str
    change: dict[str, Any] = Field(sa_column=Column(JSONB, nullable=False))
    summary: str = Field(sa_column=Column(Text, nullable=False))
    prompt: str = Field(sa_column=Column(Text, nullable=False))
    # The Claude model that wrote it.
    model: str = Field(max_length=64)
    sources: list[dict[str, Any]] = Field(
        default_factory=list,
        sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    )
    # The doc's revision when Compose read it.
    base_revision: int
    status: str = Field(
        default="proposed",
        sa_column=Column(String, nullable=False, server_default="proposed"),
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
    decided_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )


class DocVersion(SQLModel, table=True):
    """One entry in a doc's history: a change that was applied, and why (SPEC §8).

    Today only accepted Compose changes are recorded (`kind` 'compose'), with
    the prompt that caused them. `change` holds the payload as it was applied,
    plus a deleted block's content. `revision` is the doc's revision after it.
    """

    __tablename__ = "doc_version"  # type: ignore[assignment]
    __table_args__ = (
        UniqueConstraint("doc_id", "revision", name="uq_doc_version_doc_id_revision"),
        CheckConstraint("kind IN ('compose')", name="ck_doc_version_kind"),
    )

    id: int | None = Field(default=None, primary_key=True)
    public_id: uuid.UUID = Field(default_factory=uuid.uuid4, unique=True, index=True)
    doc_id: int = Field(
        sa_column=Column(Integer, ForeignKey("doc.id", ondelete="CASCADE"), nullable=False)
    )
    revision: int
    kind: str
    prompt: str = Field(sa_column=Column(Text, nullable=False))
    summary: str = Field(sa_column=Column(Text, nullable=False))
    change: dict[str, Any] = Field(sa_column=Column(JSONB, nullable=False))
    # Kept if the proposed change is ever deleted on its own. Indexed, so that
    # deleting proposed changes (a doc or workspace at a time) doesn't scan history.
    proposed_change_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("proposed_change.id", ondelete="SET NULL"),
            nullable=True,
            index=True,
        ),
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now()),
    )
