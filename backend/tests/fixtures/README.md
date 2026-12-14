# Test fixtures

## better_auth_schema.json

The schema Better Auth expects for Quire's table names (`auth_user`, `auth_session`, `auth_account`, `auth_verification` and the jwt plugin's `auth_jwks`) and plugins (username, which adds `auth_user.username` and `auth_user.displayUsername`, and jwt), as created by Better Auth's own Postgres migration for a fresh database. `tests/test_better_auth_schema.py` checks that `alembic upgrade head` produces exactly the same columns, defaults, constraints and indexes.

- `options`: the Better Auth options that affect the schema.
- `sql`: the statements Better Auth's migration runs (`compileMigrations()`).
- `tables`: the resulting schema as Postgres reports it (`tests/schema_snapshot.py`). This is what the test compares.
- `fields`: Better Auth's own field definitions (`getAuthTables()`), for reference.

### Regenerate it after upgrading Better Auth

1. Create an empty UTF-8 Postgres database.
2. From `frontend/`, apply Better Auth's own migration to that database with the same model names, `emailAndPassword` setting and plugins as `src/lib/auth.ts` (today: `username()` and `jwt()` with `auth_jwks`; for example with `getMigrations(options).runMigrations()` from `better-auth/db/migration`, or `npx auth@latest migrate` pointed at the scratch database). Keep the SQL it prints (`compileMigrations()`) in a file.
3. From `backend/`, with the virtual environment active:

   ```bash
   python -m tests.schema_snapshot postgresql+psycopg://USER@HOST:PORT/SCRATCH_DB BETTER_AUTH_VERSION path/to/better-auth.sql > /tmp/snapshot.json
   ```

4. Copy `sql` and `tables` from the output into the fixture, update `better_auth_version`, `options` and `fields`, and write a new Alembic migration for any difference. Never run Better Auth's migration against the real database: Alembic owns these tables.
5. Check the result: on a database migrated with `alembic upgrade head`, `getMigrations(options)` should report nothing in `toBeCreated` or `toBeAdded`.
