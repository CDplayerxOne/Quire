"""The migrations and the SQLModel models describe the same schema."""

from pathlib import Path
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Engine
from sqlmodel import SQLModel

import app.db.models  # noqa: F401  (registers the tables on SQLModel.metadata)
from app.db.migration_filters import include_object

BACKEND = Path(__file__).resolve().parent.parent

# Tables whose models and migrations must match exactly. Older RE:ZERO tables
# have known drift that isn't fixed yet; add a table here when a change makes
# it match (or creates it).
CHECKED_TABLES = {
    "user",
    "doc",
    "user_api_key",
    "stacks_source",
    "stacks_chunk",
    "compose_session",
    "proposed_change",
    "doc_version",
}


def test_one_migration_head() -> None:
    # Two branches that each add a migration from the same parent leave two
    # heads once both are merged, and `alembic upgrade head` refuses to run.
    # CI runs this test before the migrations so the fix below is what shows.
    config = Config()
    config.set_main_option("script_location", str(BACKEND / "migrations"))
    scripts = ScriptDirectory.from_config(config)

    heads = sorted(scripts.get_heads())

    assert len(heads) == 1, (
        f"Found {len(heads)} migration heads; there must be one.\n"
        + "".join(
            f"  {head}: {Path(scripts.get_revision(head).path).name}"
            f" (down_revision {scripts.get_revision(head).down_revision!r})\n"
            for head in heads
        )
        + "Two migrations share a parent. In the one your branch added, set"
        " down_revision (and 'Revises:' in its docstring) to the other head,"
        " then check that `alembic heads` prints one line."
    )


def _table_name(obj: Any, name: str | None, type_: str) -> str | None:
    if type_ == "table":
        return name
    return getattr(getattr(obj, "table", None), "name", None)


def _only_checked_tables(
    obj: Any, name: str | None, type_: str, reflected: bool, compare_to: Any
) -> bool:
    if not include_object(obj, name, type_, reflected, compare_to):
        return False
    return _table_name(obj, name, type_) in CHECKED_TABLES


@pytest.mark.integration
def test_models_match_migrations(db_engine: Engine) -> None:
    with db_engine.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={"include_object": _only_checked_tables, "compare_type": True},
        )
        differences = compare_metadata(context, SQLModel.metadata)

    assert differences == []
