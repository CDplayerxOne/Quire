"""Alembic creates Better Auth's tables exactly as Better Auth's own migration would."""

import json
from pathlib import Path
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine
from sqlmodel import SQLModel

import app.db.models  # noqa: F401  (registers the tables on SQLModel.metadata)
from app.db.migration_filters import include_object

from .schema_snapshot import snapshot

pytestmark = pytest.mark.integration

FIXTURE = Path(__file__).parent / "fixtures" / "better_auth_schema.json"


def test_auth_tables_match_better_auth(db_engine: Engine) -> None:
    expected = json.loads(FIXTURE.read_text())["tables"]

    with db_engine.connect() as connection:
        actual = snapshot(connection)

    for table in expected:
        assert actual[table] == expected[table], table


def _table_of(diff: Any) -> str | None:
    """The table an autogenerate diff is about (diffs are tuples, or lists of them)."""
    if isinstance(diff, list):
        return _table_of(diff[0])
    operation, *args = diff
    if operation.endswith("_table"):
        return args[0].name
    if operation.endswith("_column") or operation.startswith("modify_"):
        return args[1]
    table = getattr(args[0], "table", None)
    return getattr(table, "name", None)


def test_autogenerate_leaves_auth_tables_alone(db_engine: Engine) -> None:
    with db_engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"include_object": include_object})
        diffs = compare_metadata(context, SQLModel.metadata)

    assert [diff for diff in diffs if str(_table_of(diff)).startswith("auth_")] == []
