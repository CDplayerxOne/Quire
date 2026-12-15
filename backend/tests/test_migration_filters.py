from sqlalchemy import Column, Index, MetaData, Table, Text

from app.db.migration_filters import include_object


def make_table(name: str) -> Table:
    return Table(name, MetaData(), Column("id", Text, primary_key=True), Column("userId", Text))


def test_better_auth_tables_are_left_out_of_autogenerate() -> None:
    table = make_table("auth_session")

    assert include_object(table, "auth_session", "table", True, None) is False


def test_indexes_and_columns_on_better_auth_tables_are_left_out() -> None:
    table = make_table("auth_session")
    index = Index("auth_session_userId_idx", table.c.userId)

    assert include_object(index, index.name, "index", True, None) is False
    assert include_object(table.c.userId, "userId", "column", True, None) is False


def test_backend_tables_are_still_compared() -> None:
    table = make_table("user")

    assert include_object(table, "user", "table", False, None) is True
    assert include_object(table.c.id, "id", "column", False, None) is True
