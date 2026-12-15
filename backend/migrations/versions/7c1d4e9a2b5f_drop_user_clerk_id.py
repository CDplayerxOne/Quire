"""drop user.clerk_id

Nothing reads it since Better Auth replaced Clerk: legacy rows are linked by
verified email where auth_user_id is null. Downgrade re-adds the column and
its index, empty; the old values can't be restored.

Revision ID: 7c1d4e9a2b5f
Revises: e81dbfbceb1b
Create Date: 2026-12-15 09:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision = '7c1d4e9a2b5f'
down_revision = 'e81dbfbceb1b'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_index(op.f('ix_user_clerk_id'), table_name='user')
    op.drop_column('user', 'clerk_id')


def downgrade() -> None:
    op.add_column('user', sa.Column('clerk_id', sqlmodel.sql.sqltypes.AutoString(), nullable=True))
    op.create_index(op.f('ix_user_clerk_id'), 'user', ['clerk_id'], unique=False)
