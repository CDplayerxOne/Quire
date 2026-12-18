"""FastAPI's interactive docs and OpenAPI schema are served only in development."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from app.config import api_docs_urls

BACKEND = Path(__file__).resolve().parent.parent

DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")

# Reads the three paths from a freshly imported app and prints one status per line.
# load_dotenv is turned off first, so a developer's own backend/.env (which may
# set APP_ENV=development) can't change what these tests see.
PROBE = """
import dotenv
dotenv.load_dotenv = lambda *args, **kwargs: False
from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
for path in ("/docs", "/redoc", "/openapi.json"):
    response = client.get(path)
    print(response.status_code, response.headers.get("content-type", ""))
"""


def probe(app_env: str | None) -> list[tuple[int, str]]:
    # A fresh interpreter, because this test process has already imported the app.
    env = {key: value for key, value in os.environ.items() if key != "APP_ENV"}
    if app_env is not None:
        env["APP_ENV"] = app_env
    result = subprocess.run(
        [sys.executable, "-c", PROBE],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    lines = result.stdout.strip().splitlines()
    assert len(lines) == len(DOCS_PATHS), result.stdout
    statuses = []
    for line in lines:
        status, _, content_type = line.partition(" ")
        statuses.append((int(status), content_type))
    return statuses


@pytest.mark.parametrize(
    ("env", "served"),
    [
        ({}, False),
        ({"APP_ENV": ""}, False),
        ({"APP_ENV": "production"}, False),
        ({"APP_ENV": "staging"}, False),
        ({"APP_ENV": "Development "}, True),
        ({"APP_ENV": "development"}, True),
    ],
)
def test_api_docs_are_on_only_in_development(env: dict[str, str], served: bool) -> None:
    urls = api_docs_urls(env)

    if served:
        assert urls == {
            "docs_url": "/docs",
            "redoc_url": "/redoc",
            "openapi_url": "/openapi.json",
        }
    else:
        assert urls == {"docs_url": None, "redoc_url": None, "openapi_url": None}


def test_api_docs_are_off_by_default() -> None:
    assert [status for status, _ in probe(None)] == [404, 404, 404]


def test_api_docs_are_served_in_development() -> None:
    (docs, redoc, schema) = probe("development")

    assert docs[0] == 200
    assert docs[1].startswith("text/html")
    assert redoc[0] == 200
    assert schema[0] == 200
    assert schema[1].startswith("application/json")
