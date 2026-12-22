"""drop legacy chat

Drops RE:ZERO's chat, message, file and chunk tables (the chat tab, its
uploaded files and their Gemini embeddings). Nothing uses them any more:
Compose and Stacks replace them. Upgrading deletes whatever rows they hold.

Downgrade recreates the four tables exactly as the older migrations left them
(columns, the 768-dimension vector, hnsw_idx_on_embeddings, every ix_* index
and the foreign keys), so the older migrations' own downgrades still run. It
creates them empty: the dropped data isn't restored.

Revision ID: e6a3c9d1f4b5
Revises: d5f2b8c0e3a4
Create Date: 2026-12-22 15:00:00.000000

"""

from alembic import op
import sqlalchemy as sa
import sqlmodel
from pgvector.sqlalchemy import Vector

# revision identifiers, used by Alembic.
revision = "e6a3c9d1f4b5"
down_revision = "d5f2b8c0e3a4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Children first: message -> chat, chunk -> file.
    op.drop_table("message")
    op.drop_table("chunk")
    op.drop_table("chat")
    op.drop_table("file")


def downgrade() -> None:
    string = sqlmodel.sql.sqltypes.AutoString

    op.create_table(
        "file",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("public_id", sa.Uuid(), nullable=True),
        sa.Column("workspace_id", sa.Integer(), nullable=True),
        sa.Column("filename", string(), nullable=False),
        sa.Column("file_type", string(), nullable=False),
        sa.Column("created_at", string(), nullable=True),
        sa.Column("updated_at", string(), nullable=True),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_file_created_at", "file", ["created_at"], unique=False)
    op.create_index("ix_file_file_type", "file", ["file_type"], unique=False)
    op.create_index("ix_file_filename", "file", ["filename"], unique=False)
    op.create_index("ix_file_id", "file", ["id"], unique=False)
    op.create_index("ix_file_public_id", "file", ["public_id"], unique=True)
    op.create_index("ix_file_updated_at", "file", ["updated_at"], unique=False)
    op.create_index("ix_file_workspace_id", "file", ["workspace_id"], unique=False)

    op.create_table(
        "chat",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("name", string(), nullable=False),
        sa.Column("created_at", string(), nullable=True),
        sa.Column("updated_at", string(), nullable=True),
        sa.Column("public_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_chat_created_at", "chat", ["created_at"], unique=False)
    op.create_index("ix_chat_id", "chat", ["id"], unique=False)
    op.create_index("ix_chat_name", "chat", ["name"], unique=False)
    op.create_index("ix_chat_public_id", "chat", ["public_id"], unique=True)
    op.create_index("ix_chat_updated_at", "chat", ["updated_at"], unique=False)
    op.create_index("ix_chat_workspace_id", "chat", ["workspace_id"], unique=False)

    op.create_table(
        "chunk",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("file_id", sa.Integer(), nullable=True),
        sa.Column("workspace_id", sa.Integer(), nullable=True),
        sa.Column("content", string(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=False),
        sa.Column("embedding", Vector(768), nullable=True),
        sa.Column("created_at", string(), nullable=True),
        sa.ForeignKeyConstraint(["file_id"], ["file.id"]),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_chunk_created_at", "chunk", ["created_at"], unique=False)
    op.create_index("ix_chunk_file_id", "chunk", ["file_id"], unique=False)
    op.create_index("ix_chunk_id", "chunk", ["id"], unique=False)
    op.create_index("ix_chunk_workspace_id", "chunk", ["workspace_id"], unique=False)
    op.create_index(
        "hnsw_idx_on_embeddings",
        "chunk",
        ["embedding"],
        unique=False,
        postgresql_using="hnsw",
        postgresql_ops={"embedding": "vector_cosine_ops"},
    )

    # Column order as the older migrations left it (id came after content,
    # public_id was added last).
    op.create_table(
        "message",
        sa.Column("chat_id", sa.Integer(), nullable=False),
        sa.Column("role", string(), nullable=False),
        sa.Column("content", string(), nullable=False),
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("created_at", string(), nullable=False),
        sa.Column("public_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(["chat_id"], ["chat.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_message_chat_id", "message", ["chat_id"], unique=False)
    op.create_index("ix_message_created_at", "message", ["created_at"], unique=False)
    op.create_index("ix_message_id", "message", ["id"], unique=False)
    op.create_index("ix_message_public_id", "message", ["public_id"], unique=True)
    op.create_index("ix_message_role", "message", ["role"], unique=False)
