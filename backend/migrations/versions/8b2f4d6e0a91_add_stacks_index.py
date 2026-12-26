"""add stacks index

A Voyage embedding per Stacks chunk (1024 floats, with the model that made
it) behind an HNSW cosine index, and an index status on each source. Sources
added before indexing existed start as failed, so their page offers to index
them; nothing is embedded during the migration.

Revision ID: 8b2f4d6e0a91
Revises: 3e7a9c1d5b20
Create Date: 2026-12-21 09:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel
from pgvector.sqlalchemy import Vector


# revision identifiers, used by Alembic.
revision = '8b2f4d6e0a91'
down_revision = '3e7a9c1d5b20'
branch_labels = None
depends_on = None

# Fixed here: a migration must not change when the app's copy does.
BEFORE_INDEXING = 'Added before indexing existed. Choose Index again to index it.'


def upgrade() -> None:
    op.add_column(
        'stacks_source',
        sa.Column('index_status', sa.String(), server_default='pending', nullable=False),
    )
    op.add_column('stacks_source', sa.Column('index_error', sa.Text(), nullable=True))
    op.add_column(
        'stacks_source', sa.Column('indexed_at', sa.DateTime(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        'ck_stacks_source_index_status',
        'stacks_source',
        "index_status IN ('pending', 'indexed', 'failed')",
    )
    op.add_column('stacks_chunk', sa.Column('embedding', Vector(1024), nullable=True))
    op.add_column(
        'stacks_chunk',
        sa.Column('embedding_model', sqlmodel.sql.sqltypes.AutoString(length=64), nullable=True),
    )
    op.create_index(
        'ix_stacks_chunk_embedding',
        'stacks_chunk',
        ['embedding'],
        unique=False,
        postgresql_using='hnsw',
        postgresql_ops={'embedding': 'vector_cosine_ops'},
    )
    op.execute(
        sa.text(
            "UPDATE stacks_source SET index_status = 'failed', index_error = :message"
        ).bindparams(message=BEFORE_INDEXING)
    )


def downgrade() -> None:
    op.drop_index(
        'ix_stacks_chunk_embedding',
        table_name='stacks_chunk',
        postgresql_using='hnsw',
        postgresql_ops={'embedding': 'vector_cosine_ops'},
    )
    op.drop_column('stacks_chunk', 'embedding_model')
    op.drop_column('stacks_chunk', 'embedding')
    op.drop_constraint('ck_stacks_source_index_status', 'stacks_source', type_='check')
    op.drop_column('stacks_source', 'indexed_at')
    op.drop_column('stacks_source', 'index_error')
    op.drop_column('stacks_source', 'index_status')
