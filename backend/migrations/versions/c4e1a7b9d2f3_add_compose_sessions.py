"""add compose sessions

Compose sessions and the changes Compose proposes to a doc (SPEC §3). A
proposed change never edits the doc; accepting one comes in a later
migration's history table. Deleting a doc, workspace or user deletes its
sessions and changes.

Revision ID: c4e1a7b9d2f3
Revises: 8b2f4d6e0a91
Create Date: 2026-12-22 09:00:00.000000

"""

from alembic import op
import sqlalchemy as sa
import sqlmodel
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision = "c4e1a7b9d2f3"
down_revision = "8b2f4d6e0a91"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "compose_session",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("public_id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("doc_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["doc_id"], ["doc.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspace.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_compose_session_doc_id"), "compose_session", ["doc_id"], unique=False)
    op.create_index(
        op.f("ix_compose_session_public_id"), "compose_session", ["public_id"], unique=True
    )
    op.create_table(
        "proposed_change",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("public_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("doc_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("kind", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("change", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("model", sqlmodel.sql.sqltypes.AutoString(length=64), nullable=False),
        sa.Column(
            "sources",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("base_revision", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(), server_default="proposed", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "kind IN ('edit_text', 'insert_block', 'delete_block')", name="ck_proposed_change_kind"
        ),
        sa.CheckConstraint(
            "status IN ('proposed', 'accepted', 'rejected')", name="ck_proposed_change_status"
        ),
        sa.ForeignKeyConstraint(["doc_id"], ["doc.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["session_id"], ["compose_session.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_id", "position", name="uq_proposed_change_session_id_position"
        ),
    )
    op.create_index(op.f("ix_proposed_change_doc_id"), "proposed_change", ["doc_id"], unique=False)
    op.create_index(
        op.f("ix_proposed_change_public_id"), "proposed_change", ["public_id"], unique=True
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_proposed_change_public_id"), table_name="proposed_change")
    op.drop_index(op.f("ix_proposed_change_doc_id"), table_name="proposed_change")
    op.drop_table("proposed_change")
    op.drop_index(op.f("ix_compose_session_public_id"), table_name="compose_session")
    op.drop_index(op.f("ix_compose_session_doc_id"), table_name="compose_session")
    op.drop_table("compose_session")
