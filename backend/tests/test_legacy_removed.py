"""RE:ZERO's chat, messages, files and Gemini embeddings are gone (Compose replaces them)."""

import os
import re
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, inspect, text
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import User, Workspace
from app.main import app

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .people import Person

BACKEND = Path(__file__).resolve().parent.parent
APP = BACKEND / "app"
ID = uuid.uuid4()

LEGACY_ROUTES = [
    ("GET", f"/chats/{ID}"),
    ("POST", f"/chats/{ID}"),
    ("GET", "/messages"),
    ("POST", "/messages"),
    ("POST", f"/files/upload/{ID}"),
    ("GET", f"/files/workspace/{ID}"),
    ("GET", f"/files/get/{ID}"),
    ("DELETE", f"/files/delete/{ID}"),
    ("POST", f"/files/embed/{ID}"),
]

LEGACY_TABLES = {"chat", "message", "file", "chunk"}


@pytest.mark.parametrize(("method", "path"), LEGACY_ROUTES)
def test_legacy_route_is_gone(client: TestClient, method: str, path: str) -> None:
    # No token: a route that still existed would answer 401 before anything else.
    assert client.request(method, path).status_code == 404


def test_legacy_routes_are_not_in_the_api_schema() -> None:
    paths = app.openapi()["paths"]

    leftovers = sorted(
        path for path in paths if path.split("/")[1] in ("chats", "messages", "files")
    )

    assert leftovers == []


def test_nothing_imports_google_genai() -> None:
    genai_import = re.compile(
        r"^\s*(?:from google import genai|from google\.genai\b|import google\.genai)", re.M
    )

    importers = sorted(
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if genai_import.search(path.read_text())
    )

    assert importers == []


def test_the_app_never_loads_google_genai() -> None:
    # A fresh interpreter, because this process may have loaded it already. This
    # catches indirect imports and spellings the source check above misses.
    script = "import sys, app.main; print('google.genai' in sys.modules)"
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=BACKEND,
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "False"


def test_google_genai_is_not_a_dependency() -> None:
    requirements = (BACKEND / "requirements.txt").read_text().splitlines()

    names = {
        re.split(r"[\s=<>~!\[;]", line.strip(), maxsplit=1)[0].lower() for line in requirements
    }

    assert "google-genai" not in names


@pytest.mark.integration
def test_legacy_tables_are_gone(db_engine: Engine) -> None:
    tables = set(inspect(db_engine).get_table_names())

    assert tables & LEGACY_TABLES == set()


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
        session.exec(delete(Workspace).where(col(Workspace.user_id).in_(user_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{value}%")))
        session.commit()


@pytest.fixture
def ada(db_engine: Engine, tag: str) -> Iterator[Person]:
    key = SigningKey(kid="key-1")
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[key]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield Person(TestClient(app), key.token(sub=f"ada-{tag}", email=f"ada-{tag}@example.com"))
    app.dependency_overrides.clear()


@pytest.mark.integration
def test_deleting_a_workspace_removes_its_docs_and_sources(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    doc = ada.create_doc(workspace)
    source = ada.request(
        "POST",
        f"/workspaces/{workspace}/stacks",
        {"kind": "text", "title": "Notes", "text": "Some notes."},
    )
    assert source.status_code == 201, source.text
    listed = ada.request("GET", "/workspaces").json()
    workspace_id = next(w["id"] for w in listed if w["public_id"] == workspace)

    response = ada.request("DELETE", f"/workspaces/{workspace_id}")

    assert response.status_code == 200, response.text
    assert ada.request("GET", f"/workspaces/{workspace}").status_code == 404
    with db_engine.connect() as connection:
        left = connection.execute(
            text(
                "SELECT (SELECT count(*) FROM doc WHERE public_id = :doc)"
                " + (SELECT count(*) FROM stacks_source WHERE public_id = :source)"
            ),
            {"doc": doc["id"], "source": source.json()["id"]},
        ).scalar_one()
    assert left == 0
