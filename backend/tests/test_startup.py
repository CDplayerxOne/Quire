from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import event

from app.db.database import engine
from app.main import app


class BlockedConnection(Exception):
    pass


def test_startup_does_not_touch_the_database() -> None:
    # Alembic owns the schema, so starting the API must not create tables (or
    # open a connection at all). The listener runs before any connection is
    # attempted, so this test never reaches a real database.
    attempts: list[Any] = []

    def refuse(dialect: Any, conn_rec: Any, cargs: Any, cparams: Any) -> None:
        attempts.append(cparams.get("host"))
        raise BlockedConnection("the app opened a database connection")

    event.listen(engine, "do_connect", refuse)
    try:
        with TestClient(app) as client:
            assert client.get("/health").status_code == 200
    finally:
        event.remove(engine, "do_connect", refuse)

    assert attempts == []
