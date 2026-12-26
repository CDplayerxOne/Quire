"""add doc versions

A doc's history (SPEC §8). Each accepted Compose change is recorded with the
prompt that caused it and the doc's revision after it. Deleting a doc deletes
its history; deleting a proposed change on its own keeps the entry.

Revision ID: d5f2b8c0e3a4
Revises: c4e1a7b9d2f3
Create Date: 2026-12-22 14:15:00.000000

"""

from alembic import op
import sqlalchemy as sa
import sqlmodel
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision = "d5f2b8c0e3a4"
down_revision = "c4e1a7b9d2f3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "doc_version",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("public_id", sa.Uuid(), nullable=False),
        sa.Column("doc_id", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("kind", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("change", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("proposed_change_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('compose')", name="ck_doc_version_kind"),
        sa.ForeignKeyConstraint(["doc_id"], ["doc.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["proposed_change_id"], ["proposed_change.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("doc_id", "revision", name="uq_doc_version_doc_id_revision"),
    )
    op.create_index(
        op.f("ix_doc_version_proposed_change_id"),
        "doc_version",
        ["proposed_change_id"],
        unique=False,
    )
    op.create_index(op.f("ix_doc_version_public_id"), "doc_version", ["public_id"], unique=True)


def downgrade() -> None:
    op.drop_index(op.f("ix_doc_version_public_id"), table_name="doc_version")
    op.drop_index(op.f("ix_doc_version_proposed_change_id"), table_name="doc_version")
    op.drop_table("doc_version")
