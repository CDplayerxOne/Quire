"""create Better Auth tables

Better Auth (in Next.js) owns the data in these tables; Alembic owns their
schema so the database has one migration history. Never run Better Auth's own
`migrate` against this database.

The columns, defaults, constraints and indexes match what Better Auth 1.7.30's
Postgres (Kysely) migration creates for the auth_* model names and the
username and jwt plugins. The username plugin adds auth_user.username (unique)
and auth_user.displayUsername; both are nullable, so a Better Auth setup
without that plugin ignores them. Column names are camelCase, as Better Auth
expects. Constraint and index names are Postgres's defaults for Better Auth's
SQL. The expected schema is in tests/fixtures/better_auth_schema.json and
checked by tests/test_better_auth_schema.py.

Revision ID: e81dbfbceb1b
Revises: a222da2ab77c
Create Date: 2026-12-14 10:30:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision = 'e81dbfbceb1b'
down_revision = 'a222da2ab77c'
branch_labels = None
depends_on = None

TIMESTAMPTZ = postgresql.TIMESTAMP(timezone=True)
NOW = sa.text('CURRENT_TIMESTAMP')


def upgrade() -> None:
    op.create_table(
        'auth_user',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('name', sa.Text(), nullable=False),
        sa.Column('email', sa.Text(), nullable=False),
        sa.Column('emailVerified', sa.Boolean(), nullable=False),
        sa.Column('image', sa.Text(), nullable=True),
        sa.Column('createdAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.Column('updatedAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.Column('username', sa.Text(), nullable=True),
        sa.Column('displayUsername', sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint('id', name='auth_user_pkey'),
        sa.UniqueConstraint('email', name='auth_user_email_key'),
        sa.UniqueConstraint('username', name='auth_user_username_key'),
    )
    op.create_table(
        'auth_session',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('expiresAt', TIMESTAMPTZ, nullable=False),
        sa.Column('token', sa.Text(), nullable=False),
        sa.Column('createdAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.Column('updatedAt', TIMESTAMPTZ, nullable=False),
        sa.Column('ipAddress', sa.Text(), nullable=True),
        sa.Column('userAgent', sa.Text(), nullable=True),
        sa.Column('userId', sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint('id', name='auth_session_pkey'),
        sa.UniqueConstraint('token', name='auth_session_token_key'),
        sa.ForeignKeyConstraint(
            ['userId'], ['auth_user.id'], name='auth_session_userId_fkey', ondelete='CASCADE'
        ),
    )
    op.create_table(
        'auth_account',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('accountId', sa.Text(), nullable=False),
        sa.Column('providerId', sa.Text(), nullable=False),
        sa.Column('userId', sa.Text(), nullable=False),
        sa.Column('accessToken', sa.Text(), nullable=True),
        sa.Column('refreshToken', sa.Text(), nullable=True),
        sa.Column('idToken', sa.Text(), nullable=True),
        sa.Column('accessTokenExpiresAt', TIMESTAMPTZ, nullable=True),
        sa.Column('refreshTokenExpiresAt', TIMESTAMPTZ, nullable=True),
        sa.Column('scope', sa.Text(), nullable=True),
        sa.Column('password', sa.Text(), nullable=True),
        sa.Column('createdAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.Column('updatedAt', TIMESTAMPTZ, nullable=False),
        sa.PrimaryKeyConstraint('id', name='auth_account_pkey'),
        sa.ForeignKeyConstraint(
            ['userId'], ['auth_user.id'], name='auth_account_userId_fkey', ondelete='CASCADE'
        ),
    )
    op.create_table(
        'auth_verification',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('identifier', sa.Text(), nullable=False),
        sa.Column('value', sa.Text(), nullable=False),
        sa.Column('expiresAt', TIMESTAMPTZ, nullable=False),
        sa.Column('createdAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.Column('updatedAt', TIMESTAMPTZ, server_default=NOW, nullable=False),
        sa.PrimaryKeyConstraint('id', name='auth_verification_pkey'),
    )
    op.create_table(
        'auth_jwks',
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('publicKey', sa.Text(), nullable=False),
        sa.Column('privateKey', sa.Text(), nullable=False),
        sa.Column('createdAt', TIMESTAMPTZ, nullable=False),
        sa.Column('expiresAt', TIMESTAMPTZ, nullable=True),
        sa.Column('alg', sa.Text(), nullable=True),
        sa.Column('crv', sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint('id', name='auth_jwks_pkey'),
    )
    op.create_index('auth_session_userId_idx', 'auth_session', ['userId'])
    op.create_index('auth_account_userId_idx', 'auth_account', ['userId'])
    op.create_index('auth_verification_identifier_idx', 'auth_verification', ['identifier'])


def downgrade() -> None:
    op.drop_index('auth_verification_identifier_idx', table_name='auth_verification')
    op.drop_index('auth_account_userId_idx', table_name='auth_account')
    op.drop_index('auth_session_userId_idx', table_name='auth_session')
    op.drop_table('auth_jwks')
    op.drop_table('auth_verification')
    op.drop_table('auth_account')
    op.drop_table('auth_session')
    op.drop_table('auth_user')
