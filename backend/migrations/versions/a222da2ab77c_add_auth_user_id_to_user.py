"""add auth_user_id to user

Links each backend user to its Better Auth user (the JWT's sub). Nullable so
rows from before Better Auth keep working; they are linked by email on their
first sign-in.

Revision ID: a222da2ab77c
Revises: 406a72b3b5de
Create Date: 2026-12-14 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision = 'a222da2ab77c'
down_revision = '406a72b3b5de'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('user', sa.Column('auth_user_id', sqlmodel.sql.sqltypes.AutoString(), nullable=True))
    op.create_index(op.f('ix_user_auth_user_id'), 'user', ['auth_user_id'], unique=True)


def downgrade() -> None:
    op.drop_index(op.f('ix_user_auth_user_id'), table_name='user')
    op.drop_column('user', 'auth_user_id')
