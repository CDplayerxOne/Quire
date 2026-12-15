"""Docs made of blocks, through the HTTP API (needs a migrated Postgres)."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlmodel import Session, SQLModel, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.migration_filters import include_object
from app.db.models import Doc, User, Workspace
from app.main import app
from app.schemas.docs import DocUpdate
from app.services import docs
from app.services.workspace_access import DocNotFoundError

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey

pytestmark = pytest.mark.integration

STALE = "This doc changed since you opened it. Reload to see the latest version."


@dataclass
class Person:
    """A signed-in user, talking to the API with their own token."""

    client: TestClient
    token: str

    def request(self, method: str, path: str, json: Any = None) -> httpx.Response:
        return self.client.request(
            method, path, json=json, headers={"Authorization": f"Bearer {self.token}"}
        )

    def workspace(self, name: str = "Research") -> str:
        response = self.request("POST", "/workspaces", {"name": name})
        assert response.status_code == 200, response.text
        return str(response.json()["public_id"])

    def create_doc(self, workspace: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        response = self.request("POST", f"/workspaces/{workspace}/docs", body or {"title": "Notes"})
        assert response.status_code == 201, response.text
        return dict(response.json())


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A marker for this test's users. Their docs, workspaces and rows go after the test."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
        workspace_ids = select(Workspace.id).where(col(Workspace.user_id).in_(user_ids))
        session.exec(delete(Doc).where(col(Doc.workspace_id).in_(workspace_ids)))
        session.exec(delete(Workspace).where(col(Workspace.user_id).in_(user_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{value}%")))
        session.commit()


@pytest.fixture
def key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def client(key: SigningKey, db_engine: Engine) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[key]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def ada(client: TestClient, key: SigningKey, tag: str) -> Person:
    return Person(client, key.token(sub=f"ada-{tag}", email=f"ada-{tag}@example.com"))


@pytest.fixture
def bob(client: TestClient, key: SigningKey, tag: str) -> Person:
    return Person(client, key.token(sub=f"bob-{tag}", email=f"bob-{tag}@example.com"))


BLOCKS = [
    {"type": "text", "markdown": "# Intro\n\nTwo paragraphs.\n\nOf *markdown*."},
    {"type": "image", "src": "https://example.com/chart.png", "alt": "A chart"},
    {"type": "widget", "widget": "checklist", "props": {"items": ["read", "ask"]}},
]


def test_create_then_get_a_doc(ada: Person) -> None:
    workspace = ada.workspace()

    created = ada.create_doc(workspace, {"title": "  Notes  "})
    fetched = ada.request("GET", f"/docs/{created['id']}")

    assert fetched.status_code == 200
    assert fetched.json() == created
    assert created["title"] == "Notes"
    assert created["workspace_id"] == workspace
    assert created["blocks"] == []
    assert created["revision"] == 1
    assert created["created_at"] and created["updated_at"]


def test_blocks_round_trip_with_their_ids(ada: Person) -> None:
    workspace = ada.workspace()
    kept = str(uuid.uuid4())
    blocks = [{**BLOCKS[0], "id": kept}, *BLOCKS[1:]]

    created = ada.create_doc(workspace, {"title": "Notes", "blocks": blocks})
    fetched = ada.request("GET", f"/docs/{created['id']}").json()

    assert fetched["blocks"][0] == {**BLOCKS[0], "id": kept}
    assert [block["type"] for block in fetched["blocks"]] == ["text", "image", "widget"]
    assert all(uuid.UUID(block["id"]) for block in fetched["blocks"])
    assert fetched["blocks"][1]["alt"] == "A chart"
    assert fetched["blocks"][2]["props"] == {"items": ["read", "ask"]}


def test_list_shows_summaries_newest_first(ada: Person) -> None:
    workspace = ada.workspace()
    first = ada.create_doc(workspace, {"title": "First", "blocks": BLOCKS})
    second = ada.create_doc(workspace, {"title": "Second"})
    ada.request("PATCH", f"/docs/{first['id']}", {"title": "First, edited"})

    response = ada.request("GET", f"/workspaces/{workspace}/docs")

    assert response.status_code == 200
    summaries = response.json()
    assert [doc["id"] for doc in summaries] == [first["id"], second["id"]]
    assert summaries[0]["title"] == "First, edited"
    assert "blocks" not in summaries[0]
    assert set(summaries[0]) == {"id", "title", "revision", "created_at", "updated_at"}


def test_list_only_shows_the_workspaces_docs(ada: Person) -> None:
    one, two = ada.workspace("One"), ada.workspace("Two")
    ada.create_doc(one, {"title": "In one"})

    assert ada.request("GET", f"/workspaces/{two}/docs").json() == []


def test_patch_replaces_and_increments_the_revision(ada: Person) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes", "blocks": BLOCKS})
    kept = doc["blocks"][0]

    response = ada.request(
        "PATCH",
        f"/docs/{doc['id']}",
        {"blocks": [{**kept, "markdown": "Rewritten."}], "revision": 1},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "Notes"
    assert body["blocks"] == [{**kept, "markdown": "Rewritten."}]
    assert body["revision"] == 2
    assert body["updated_at"] >= doc["updated_at"]
    assert ada.request("GET", f"/docs/{doc['id']}").json() == body

    retitled = ada.request("PATCH", f"/docs/{doc['id']}", {"title": "Renamed"}).json()
    assert retitled["title"] == "Renamed"
    assert retitled["blocks"] == body["blocks"]
    assert retitled["revision"] == 3


def test_stale_revision_is_refused_and_changes_nothing(ada: Person) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes", "blocks": BLOCKS})
    ada.request("PATCH", f"/docs/{doc['id']}", {"title": "Theirs", "revision": 1})

    response = ada.request(
        "PATCH", f"/docs/{doc['id']}", {"title": "Mine", "blocks": [], "revision": 1}
    )

    assert response.status_code == 409
    assert response.json() == {"detail": STALE}
    current = ada.request("GET", f"/docs/{doc['id']}").json()
    assert current["title"] == "Theirs"
    assert current["revision"] == 2
    assert len(current["blocks"]) == 3


def test_delete_then_the_doc_is_gone(ada: Person) -> None:
    workspace = ada.workspace()
    doc = ada.create_doc(workspace)

    response = ada.request("DELETE", f"/docs/{doc['id']}")

    assert response.status_code == 204
    assert response.content == b""
    assert ada.request("GET", f"/docs/{doc['id']}").status_code == 404
    assert ada.request("DELETE", f"/docs/{doc['id']}").status_code == 404
    assert ada.request("GET", f"/workspaces/{workspace}/docs").json() == []


@pytest.mark.parametrize(
    ("method", "body"),
    [("GET", None), ("PATCH", {"title": "Mine now"}), ("DELETE", None)],
)
def test_another_users_doc_is_not_found(
    ada: Person, bob: Person, method: str, body: dict[str, str] | None
) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Private", "blocks": BLOCKS})

    response = bob.request(method, f"/docs/{doc['id']}", body)

    assert response.status_code == 404
    assert response.json() == {"detail": "Doc not found"}
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc


@pytest.mark.parametrize(("method", "body"), [("GET", None), ("POST", {"title": "Sneaky"})])
def test_another_users_workspace_is_not_found(
    ada: Person, bob: Person, method: str, body: dict[str, str] | None
) -> None:
    workspace = ada.workspace()
    ada.create_doc(workspace, {"title": "Private"})

    response = bob.request(method, f"/workspaces/{workspace}/docs", body)

    assert response.status_code == 404
    assert response.json() == {"detail": "Workspace not found"}
    assert [doc["title"] for doc in ada.request("GET", f"/workspaces/{workspace}/docs").json()] == [
        "Private"
    ]


def test_unknown_ids_are_not_found(ada: Person) -> None:
    assert ada.request("GET", f"/docs/{uuid.uuid4()}").status_code == 404
    assert ada.request("GET", f"/workspaces/{uuid.uuid4()}/docs").status_code == 404
    assert (
        ada.request("POST", f"/workspaces/{uuid.uuid4()}/docs", {"title": "x"}).status_code == 404
    )


def test_invalid_bodies_are_rejected(ada: Person) -> None:
    workspace = ada.workspace()
    doc = ada.create_doc(workspace)

    bad_create = ada.request(
        "POST", f"/workspaces/{workspace}/docs", {"title": "x", "blocks": [{"type": "table"}]}
    )
    bad_patch = ada.request("PATCH", f"/docs/{doc['id']}", {"title": ""})

    assert bad_create.status_code == 422
    assert bad_patch.status_code == 422
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc


@pytest.mark.parametrize(
    "raw",
    [
        '{"title": "No\\u0000tes"}',
        '{"title": "x", "blocks": [{"type": "text", "markdown": "a\\u0000b"}]}',
        '{"title": "x", "blocks": [{"type": "image", "src": "https://a.example/", "alt": "\\u0000"}]}',
        '{"title": "x", "blocks": [{"type": "widget", "widget": "w", "props": {"k": "\\u0000"}}]}',
    ],
    ids=["nul-title", "nul-markdown", "nul-alt", "nul-props"],
)
def test_values_postgres_cant_store_are_refused(ada: Person, raw: str) -> None:
    workspace = ada.workspace()

    response = ada.client.post(
        f"/workspaces/{workspace}/docs",
        content=raw,
        headers={"Authorization": f"Bearer {ada.token}", "Content-Type": "application/json"},
    )

    assert response.status_code == 422
    assert ada.request("GET", f"/workspaces/{workspace}/docs").json() == []


def _load(session: Session, doc_id: str) -> tuple[Doc, Workspace]:
    row = session.exec(
        select(Doc, Workspace)
        .join(Workspace, col(Workspace.id) == col(Doc.workspace_id))
        .where(Doc.public_id == uuid.UUID(doc_id))
    ).one()
    return row[0], row[1]


def test_update_without_a_revision_goes_on_top_of_a_change_made_meanwhile(
    ada: Person, db_engine: Engine
) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes"})
    with Session(db_engine) as session:
        loaded, workspace = _load(session, doc["id"])
        # Someone else saves after this request loaded the doc.
        assert ada.request("PATCH", f"/docs/{doc['id']}", {"title": "Theirs"}).status_code == 200

        updated = docs.update_doc(session, loaded, workspace, DocUpdate(title="Mine"))

    assert updated.title == "Mine"
    assert updated.revision == 3


def test_update_of_a_doc_deleted_meanwhile_is_not_found(ada: Person, db_engine: Engine) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes"})
    with Session(db_engine) as session:
        loaded, workspace = _load(session, doc["id"])
        assert ada.request("DELETE", f"/docs/{doc['id']}").status_code == 204

        with pytest.raises(DocNotFoundError):
            docs.update_doc(session, loaded, workspace, DocUpdate(title="Mine", revision=1))


def test_deleting_a_workspace_deletes_its_docs(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    doc = ada.create_doc(workspace, {"title": "Notes", "blocks": BLOCKS})

    with db_engine.begin() as connection:
        connection.execute(text("DELETE FROM workspace WHERE public_id = :id"), {"id": workspace})

    with Session(db_engine) as session:
        assert (
            session.exec(select(Doc).where(Doc.public_id == uuid.UUID(doc["id"]))).first() is None
        )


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


def test_doc_model_matches_its_migration(db_engine: Engine) -> None:
    with db_engine.connect() as connection:
        context = MigrationContext.configure(
            connection, opts={"include_object": include_object, "compare_type": True}
        )
        diffs = compare_metadata(context, SQLModel.metadata)

    assert [diff for diff in diffs if _table_of(diff) == "doc"] == []
