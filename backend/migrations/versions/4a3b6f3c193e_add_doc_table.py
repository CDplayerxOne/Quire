"""add doc table

A doc is an ordered list of blocks stored as JSONB (SPEC §10, doc storage).
Deleting a workspace deletes its docs. The (workspace_id, updated_at) index
serves a workspace's doc list, newest first.

Revision ID: 4a3b6f3c193e
Revises: 7c1d4e9a2b5f
Create Date: 2026-12-15 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision = '4a3b6f3c193e'
down_revision = '7c1d4e9a2b5f'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'doc',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('public_id', sa.Uuid(), nullable=False),
        sa.Column('workspace_id', sa.Integer(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column(
            'blocks',
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column('revision', sa.Integer(), server_default=sa.text('1'), nullable=False),
        sa.Column(
            'created_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.Column(
            'updated_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(['workspace_id'], ['workspace.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_doc_public_id'), 'doc', ['public_id'], unique=True)
    op.create_index(
        'ix_doc_workspace_id_updated_at', 'doc', ['workspace_id', 'updated_at'], unique=False
    )


def downgrade() -> None:
    op.drop_index('ix_doc_workspace_id_updated_at', table_name='doc')
    op.drop_index(op.f('ix_doc_public_id'), table_name='doc')
    op.drop_table('doc')
