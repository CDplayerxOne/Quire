"""add stacks sources

Sources in a workspace's Stacks and the chunks their text is split into, each
with a sha256 hash so built content can tell when its source changed (SPEC
§10, staleness). Deleting a workspace deletes its sources; deleting a source
deletes its chunks.

Revision ID: 3e7a9c1d5b20
Revises: 9bf28c21e97e
Create Date: 2026-12-17 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision = '3e7a9c1d5b20'
down_revision = '9bf28c21e97e'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'stacks_source',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('public_id', sa.Uuid(), nullable=False),
        sa.Column('workspace_id', sa.Integer(), nullable=False),
        sa.Column('kind', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('content_hash', sqlmodel.sql.sqltypes.AutoString(length=64), nullable=False),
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
    op.create_index(
        op.f('ix_stacks_source_public_id'), 'stacks_source', ['public_id'], unique=True
    )
    op.create_index(
        'ix_stacks_source_workspace_id_updated_at',
        'stacks_source',
        ['workspace_id', 'updated_at'],
        unique=False,
    )
    op.create_table(
        'stacks_chunk',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('public_id', sa.Uuid(), nullable=False),
        sa.Column('source_id', sa.Integer(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('start', sa.Integer(), nullable=False),
        sa.Column('end', sa.Integer(), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('content_hash', sqlmodel.sql.sqltypes.AutoString(length=64), nullable=False),
        sa.ForeignKeyConstraint(['source_id'], ['stacks_source.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('source_id', 'position', name='uq_stacks_chunk_source_id_position'),
    )
    op.create_index(op.f('ix_stacks_chunk_public_id'), 'stacks_chunk', ['public_id'], unique=True)
    op.create_index(op.f('ix_stacks_chunk_source_id'), 'stacks_chunk', ['source_id'], unique=False)
    op.create_index(
        op.f('ix_stacks_chunk_content_hash'), 'stacks_chunk', ['content_hash'], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f('ix_stacks_chunk_content_hash'), table_name='stacks_chunk')
    op.drop_index(op.f('ix_stacks_chunk_source_id'), table_name='stacks_chunk')
    op.drop_index(op.f('ix_stacks_chunk_public_id'), table_name='stacks_chunk')
    op.drop_table('stacks_chunk')
    op.drop_index('ix_stacks_source_workspace_id_updated_at', table_name='stacks_source')
    op.drop_index(op.f('ix_stacks_source_public_id'), table_name='stacks_source')
    op.drop_table('stacks_source')
