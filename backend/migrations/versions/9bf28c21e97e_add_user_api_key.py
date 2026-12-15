"""add user_api_key

Each user's own key for an AI provider (today only Claude), encrypted with the
server's API_KEY_ENCRYPTION_KEYS. One row per user and provider; deleting a
user deletes their keys.

Revision ID: 9bf28c21e97e
Revises: e81dbfbceb1b
Create Date: 2026-12-15 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision = '9bf28c21e97e'
down_revision = 'e81dbfbceb1b'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'user_api_key',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('provider', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('ciphertext', sa.Text(), nullable=False),
        sa.Column('last_four', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('user_id', 'provider', name='uq_user_api_key_user_id_provider'),
    )


def downgrade() -> None:
    op.drop_table('user_api_key')
