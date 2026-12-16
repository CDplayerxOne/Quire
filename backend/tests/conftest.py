import os

# app.config builds a Gemini client at import time and that raises without a
# key. Set a fake one before importing the app; tests never call Gemini.
os.environ.setdefault("GENAI_API_KEY", "test-key-not-real")

from collections.abc import Iterator  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import Engine  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture
def client() -> TestClient:
    # Startup needs no database (Alembic owns the schema), but routes that
    # query one still do: those tests use db_engine and are marked integration.
    return TestClient(app)


@pytest.fixture
def db_engine() -> Iterator[Engine]:
    """The app's engine, for tests marked integration.

    They expect DATABASE_URL to point at a Postgres that has been migrated with
    `alembic upgrade head`. Without DATABASE_URL they are skipped; CI sets it.
    """
    if not os.environ.get("DATABASE_URL"):
        pytest.skip("integration test: set DATABASE_URL to a migrated Postgres")
    from app.db.database import engine

    yield engine


@pytest.fixture(autouse=True)
def no_claude_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep the developer's own Claude credentials out of every test.

    Requests must carry the user's saved key, never one from the environment,
    and an unreachable base URL means a request that escapes the fakes fails
    instead of reaching the real API.
    """
    for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://claude.invalid")
