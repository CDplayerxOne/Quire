from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import event

from app.db.database import engine
from app.main import app


class BlockedConnection(Exception):
    pass


def test_startup_does_not_touch_the_database() -> None:
    # Alembic owns the schema, so starting the API must not create tables (or
    # open a connection at all).
    #
    # Two listeners, because in CI earlier integration tests leave a live
    # connection in the engine's pool: reusing it fires engine_connect but not
    # do_connect. do_connect refuses new connections, so this test never
    # reaches a real database.
    connections: list[str] = []

    def refuse(dialect: Any, conn_rec: Any, cargs: Any, cparams: Any) -> None:
        connections.append("new")
        raise BlockedConnection("the app opened a database connection")

    def record(connection: Any) -> None:
        connections.append("from the pool")

    event.listen(engine, "do_connect", refuse)
    event.listen(engine, "engine_connect", record)
    try:
        with TestClient(app) as client:
            assert client.get("/health").status_code == 200
    finally:
        event.remove(engine, "do_connect", refuse)
        event.remove(engine, "engine_connect", record)

    assert connections == []
