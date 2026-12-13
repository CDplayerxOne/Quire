import os

# app.config builds a Gemini client at import time and that raises without a
# key. Set a fake one before importing the app; tests never call Gemini.
os.environ.setdefault("GENAI_API_KEY", "test-key-not-real")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture
def client() -> TestClient:
    # Not used as a context manager on purpose: that would run the lifespan,
    # which creates tables and so needs a live Postgres.
    return TestClient(app)
