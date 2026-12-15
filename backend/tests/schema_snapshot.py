"""Describe Better Auth's tables as Postgres sees them, to compare two databases.

Run as a script to regenerate tests/fixtures/better_auth_schema.json from a
database that Better Auth's own migration has set up (see tests/fixtures/README.md).
"""

import json
import sys
from typing import Any

from sqlalchemy import Connection, create_engine, text

AUTH_TABLES = ["auth_user", "auth_session", "auth_account", "auth_verification", "auth_jwks"]


def snapshot(connection: Connection) -> dict[str, Any]:
    tables: dict[str, Any] = {}
    for table in AUTH_TABLES:
        columns = connection.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = :table
                ORDER BY ordinal_position
                """
            ),
            {"table": table},
        ).all()
        constraints = connection.execute(
            text(
                """
                SELECT conname, pg_get_constraintdef(oid)
                FROM pg_constraint
                WHERE conrelid = to_regclass(:table)
                ORDER BY conname
                """
            ),
            {"table": table},
        ).all()
        # Indexes that back a constraint are covered by the constraints above.
        indexes = connection.execute(
            text(
                """
                SELECT i.indexname, i.indexdef
                FROM pg_indexes i
                WHERE i.schemaname = current_schema() AND i.tablename = :table
                  AND NOT EXISTS (
                    SELECT 1 FROM pg_constraint c WHERE c.conname = i.indexname
                  )
                ORDER BY i.indexname
                """
            ),
            {"table": table},
        ).all()
        tables[table] = {
            "columns": [
                {
                    "name": name,
                    "type": data_type,
                    "nullable": is_nullable == "YES",
                    "default": default,
                }
                for name, data_type, is_nullable, default in columns
            ],
            "constraints": {name: definition for name, definition in constraints},
            "indexes": {
                name: definition.replace(f"{_schema(connection)}.", "")
                for name, definition in indexes
            },
        }
    return tables


def _schema(connection: Connection) -> str:
    return str(connection.execute(text("SELECT current_schema()")).scalar_one())


if __name__ == "__main__":
    url, version, sql_file = sys.argv[1:4]
    with create_engine(url).connect() as conn:
        statements = [s.strip() for s in open(sql_file).read().split(";") if s.strip()]
        print(
            json.dumps(
                {
                    "better_auth_version": version,
                    "sql": statements,
                    "tables": snapshot(conn),
                },
                indent=2,
            )
        )
