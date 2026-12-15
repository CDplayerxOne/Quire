"""Filters for Alembic autogenerate (used by migrations/env.py)."""

from typing import Any

# Better Auth's tables (auth_user, auth_session, ...) are created by Alembic
# migrations, but Better Auth reads and writes them from Next.js and there are
# no SQLModel models for them. Without this filter, autogenerate would see
# tables missing from the models and emit drop_table for them.
BETTER_AUTH_TABLE_PREFIX = "auth_"


def _table_name(obj: Any, name: str | None, type_: str) -> str | None:
    if type_ == "table":
        return name
    table = getattr(obj, "table", None)
    return getattr(table, "name", None)


def include_object(
    obj: Any, name: str | None, type_: str, reflected: bool, compare_to: Any
) -> bool:
    table_name = _table_name(obj, name, type_)
    return not (table_name or "").startswith(BETTER_AUTH_TABLE_PREFIX)
