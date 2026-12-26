"""Stacks sources and their chunks, through the HTTP API (needs a migrated Postgres)."""

import hashlib
import uuid
from collections.abc import Iterator
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import StacksChunk, StacksSource, User, Workspace
from app.main import app
from app.services.stacks_chunks import split_into_chunks

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .people import Person

pytestmark = pytest.mark.integration


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A marker for this test's users. Their workspaces (and so sources) go after the test."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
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


def words(count: int, word: str) -> str:
    return " ".join([word] * count)


# Three sections, each a heading and two paragraphs too long to share a chunk.
SECTIONS = [f"# Part {n}\n\n{words(400, f'a{n}')}\n\n{words(400, f'b{n}')}" for n in range(3)]
LONG_TEXT = "\n\n".join(SECTIONS)


def add_source(
    person: Person, workspace: str, text_: str = "Some notes.", title: str = "Notes"
) -> dict[str, Any]:
    response = person.request(
        "POST", f"/workspaces/{workspace}/stacks", {"kind": "text", "title": title, "text": text_}
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


def later(a: str, b: str) -> bool:
    return datetime.fromisoformat(a) > datetime.fromisoformat(b)


INDEX_FIELDS = ("index_status", "index_error", "indexed_at")


def without_index(source: dict[str, Any]) -> dict[str, Any]:
    """A source minus its index status, which a background task changes after
    the request that added it returns (tests/test_stacks_index.py covers it)."""
    return {name: value for name, value in source.items() if name not in INDEX_FIELDS}


def chunk_ids(source: dict[str, Any]) -> dict[str, str]:
    """Chunk id by content hash."""
    return {chunk["content_hash"]: chunk["id"] for chunk in source["chunks"]}


def test_add_then_read_a_text_source(ada: Person) -> None:
    workspace = ada.workspace()

    created = add_source(ada, workspace, LONG_TEXT + "\r\n\r\n", title="  Field notes ")
    fetched = ada.request("GET", f"/stacks/{created['id']}")

    assert fetched.status_code == 200
    assert without_index(fetched.json()) == without_index(created)
    assert created["index_status"] == "pending"
    assert created["kind"] == "text"
    assert created["title"] == "Field notes"
    assert created["workspace_id"] == workspace
    assert created["text"] == LONG_TEXT
    assert created["created_at"] and created["updated_at"]
    expected = split_into_chunks(LONG_TEXT)
    assert created["chunk_count"] == len(expected) > 3
    assert [
        (chunk["position"], chunk["start"], chunk["end"], chunk["content_hash"])
        for chunk in created["chunks"]
    ] == [(span.position, span.start, span.end, span.content_hash) for span in expected]
    assert "text" not in created["chunks"][0]
    assert len({chunk["id"] for chunk in created["chunks"]}) == len(expected)


def test_list_shows_summaries_newest_first(ada: Person) -> None:
    workspace = ada.workspace()
    first = add_source(ada, workspace, title="First")
    second = add_source(ada, workspace, title="Second")
    ada.request("PATCH", f"/stacks/{first['id']}", {"title": "First, renamed"})

    listed = ada.request("GET", f"/workspaces/{workspace}/stacks")

    assert listed.status_code == 200
    body = listed.json()
    assert [item["id"] for item in body] == [first["id"], second["id"]]
    assert body[0]["title"] == "First, renamed"
    assert set(body[0]) == {
        "id",
        "kind",
        "title",
        "content_hash",
        "chunk_count",
        "created_at",
        "updated_at",
        "index_status",
        "index_error",
        "indexed_at",
    }
    assert body[1]["chunk_count"] == 1


def test_list_does_not_fetch_source_bodies(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    add_source(ada, workspace, LONG_TEXT)
    columns: set[str] = set()

    def observe(_conn: Any, cursor: Any, statement: str, *_: Any) -> None:
        if cursor.description and "stacks_source" in statement.lower():
            columns.update(field.name for field in cursor.description)

    event.listen(db_engine, "after_cursor_execute", observe)
    try:
        response = ada.request("GET", f"/workspaces/{workspace}/stacks")
    finally:
        event.remove(db_engine, "after_cursor_execute", observe)
    assert response.status_code == 200
    assert "title" in columns and "text" not in columns


@pytest.mark.parametrize("title", [None, "Renamed", "Notes"], ids=["get", "patch", "noop-patch"])
def test_detail_is_one_revision(ada: Person, db_engine: Engine, title: str | None) -> None:
    source = add_source(ada, ada.workspace())
    attempted = False

    def concurrent_edit(_conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        # At the boundary between reading the source and its chunks, let a second
        # connection replace the source if it can acquire the row immediately.
        nonlocal attempted
        if attempted or "from stacks_chunk" not in statement.lower():
            return
        attempted = True
        replacement = "A concurrent edit."
        digest = hashlib.sha256(replacement.encode()).hexdigest()
        try:
            with db_engine.begin() as writer:
                row_id = writer.execute(
                    text("SELECT id FROM stacks_source WHERE public_id=:id FOR UPDATE NOWAIT"),
                    {"id": source["id"]},
                ).scalar_one()
                values = {"id": row_id, "text": replacement, "hash": digest}
                writer.execute(
                    text("UPDATE stacks_source SET text=:text, content_hash=:hash WHERE id=:id"),
                    values,
                )
                writer.execute(
                    text(
                        'UPDATE stacks_chunk SET text=:text, "end"=:end, content_hash=:hash '
                        "WHERE source_id=:id"
                    ),
                    {**values, "end": len(replacement)},
                )
        except OperationalError as error:
            if getattr(error.orig, "sqlstate", None) != "55P03":  # lock_not_available
                raise

    event.listen(db_engine, "before_cursor_execute", concurrent_edit)
    try:
        path = f"/stacks/{source['id']}"
        response = (
            ada.request("GET", path)
            if title is None
            else ada.request("PATCH", path, {"title": title})
        )
    finally:
        event.remove(db_engine, "before_cursor_execute", concurrent_edit)

    assert attempted
    assert response.status_code == 200
    detail = response.json()
    assert detail["title"] == (title or source["title"])
    assert detail["chunks"] == source["chunks"]
    assert detail["text"] == source["text"]


def test_list_only_shows_the_workspaces_sources(ada: Person) -> None:
    research = ada.workspace("Research")
    other = ada.workspace("Other")
    add_source(ada, other)

    assert ada.request("GET", f"/workspaces/{research}/stacks").json() == []


def test_patch_with_same_text_keeps_every_chunk_id_and_hash(ada: Person) -> None:
    source = add_source(ada, ada.workspace(), LONG_TEXT)

    patched = ada.request("PATCH", f"/stacks/{source['id']}", {"text": LONG_TEXT + "\r\n"})

    assert patched.status_code == 200
    assert without_index(patched.json()) == without_index(source)


def test_patch_keeps_ids_of_unchanged_chunks_and_replaces_the_rest(ada: Person) -> None:
    source = add_source(ada, ada.workspace(), LONG_TEXT)
    edited = LONG_TEXT.replace("a1 a1", "a1 changed a1", 1) + "\n\n# Part 3\n\nNew."

    patched = ada.request("PATCH", f"/stacks/{source['id']}", {"text": edited})

    assert patched.status_code == 200
    body = patched.json()
    assert body["text"] == edited
    assert body["content_hash"] != source["content_hash"]
    expected = split_into_chunks(edited)
    assert [
        (chunk["position"], chunk["start"], chunk["end"], chunk["content_hash"])
        for chunk in body["chunks"]
    ] == [(span.position, span.start, span.end, span.content_hash) for span in expected]
    before, after = chunk_ids(source), chunk_ids(body)
    kept = before.keys() & after.keys()
    assert kept and len(kept) < len(after)
    assert all(after[hash_] == before[hash_] for hash_ in kept)
    assert not (set(after.values()) - {after[hash_] for hash_ in kept}) & set(before.values())
    assert later(body["updated_at"], source["updated_at"])


def test_patch_that_reorders_sections_keeps_every_chunk(ada: Person) -> None:
    source = add_source(ada, ada.workspace(), LONG_TEXT)
    reordered = "\n\n".join(reversed(SECTIONS))

    body = ada.request("PATCH", f"/stacks/{source['id']}", {"text": reordered}).json()

    assert chunk_ids(body) == chunk_ids(source)
    assert [chunk["position"] for chunk in body["chunks"]] == list(range(len(body["chunks"])))


def test_patch_title_only_keeps_chunks(ada: Person) -> None:
    source = add_source(ada, ada.workspace(), LONG_TEXT)

    patched = ada.request("PATCH", f"/stacks/{source['id']}", {"title": "Renamed"})

    assert patched.status_code == 200
    body = patched.json()
    assert body["title"] == "Renamed"
    assert body["chunks"] == source["chunks"]
    assert body["text"] == source["text"]
    assert later(body["updated_at"], source["updated_at"])


def test_delete_removes_the_source_and_its_chunks(ada: Person, db_engine: Engine) -> None:
    source = add_source(ada, ada.workspace(), LONG_TEXT)

    deleted = ada.request("DELETE", f"/stacks/{source['id']}")

    assert deleted.status_code == 204
    assert ada.request("GET", f"/stacks/{source['id']}").status_code == 404
    with Session(db_engine) as session:
        chunk_public_ids = [uuid.UUID(chunk["id"]) for chunk in source["chunks"]]
        assert (
            session.exec(
                select(StacksChunk).where(col(StacksChunk.public_id).in_(chunk_public_ids))
            ).first()
            is None
        )


def test_another_users_source_and_workspace_are_not_found(ada: Person, bob: Person) -> None:
    workspace = ada.workspace()
    source = add_source(ada, workspace)
    path = f"/stacks/{source['id']}"
    body = {"kind": "text", "title": "Mine now", "text": "x"}

    for method, url, json in [
        ("GET", path, None),
        ("PATCH", path, {"title": "Mine now"}),
        ("DELETE", path, None),
    ]:
        response = bob.request(method, url, json)
        assert response.status_code == 404, (method, response.text)
        assert response.json() == {"detail": "Source not found"}
    for method, json in [("GET", None), ("POST", body)]:
        response = bob.request(method, f"/workspaces/{workspace}/stacks", json)
        assert response.status_code == 404, (method, response.text)
        assert response.json() == {"detail": "Workspace not found"}

    assert without_index(ada.request("GET", path).json()) == without_index(source)


def test_unknown_ids_are_not_found(ada: Person) -> None:
    unknown = uuid.uuid4()

    assert ada.request("GET", f"/stacks/{unknown}").status_code == 404
    assert ada.request("PATCH", f"/stacks/{unknown}", {"title": "T"}).status_code == 404
    assert ada.request("DELETE", f"/stacks/{unknown}").status_code == 404
    assert ada.request("GET", f"/workspaces/{unknown}/stacks").status_code == 404


def test_invalid_bodies_are_rejected(ada: Person) -> None:
    workspace = ada.workspace()
    source = add_source(ada, workspace)

    for body in [
        {"kind": "pdf", "title": "T", "text": "x"},
        {"kind": "text", "title": "T", "text": "  "},
        {"kind": "text", "title": "T", "text": "a\x00b"},
    ]:
        response = ada.request("POST", f"/workspaces/{workspace}/stacks", body)
        assert response.status_code == 422, body
    for body in [{}, {"text": None}]:
        response = ada.request("PATCH", f"/stacks/{source['id']}", body)
        assert response.status_code == 422, body


def test_deleting_a_workspace_deletes_its_sources(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    source = add_source(ada, workspace, LONG_TEXT)

    with db_engine.begin() as connection:
        connection.execute(text("DELETE FROM workspace WHERE public_id = :id"), {"id": workspace})

    with Session(db_engine) as session:
        assert (
            session.exec(
                select(StacksSource).where(StacksSource.public_id == uuid.UUID(source["id"]))
            ).first()
            is None
        )
        chunk_public_ids = [uuid.UUID(chunk["id"]) for chunk in source["chunks"]]
        assert (
            session.exec(
                select(StacksChunk).where(col(StacksChunk.public_id).in_(chunk_public_ids))
            ).first()
            is None
        )


def test_pdf_upload_ticket_is_owner_scoped_and_does_not_create_a_source(
    ada: Person, bob: Person, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services.stacks_uploads import pdf_s3_client

    calls = []

    def presign(**kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        return {"url": "https://storage.invalid", "fields": {"key": kwargs["Key"]}}

    monkeypatch.setattr(pdf_s3_client(), "generate_presigned_post", presign)
    workspace = ada.workspace()
    path = f"/workspaces/{workspace}/stacks/uploads"
    body = {"content_type": "application/pdf"}
    assert bob.request("POST", path, body).status_code == 404
    assert (
        ada.request("POST", f"/workspaces/{uuid.uuid4()}/stacks/uploads", body).status_code == 404
    )
    for invalid in [{"content_type": "text/html"}, {**body, "key": "other"}, {}]:
        assert ada.request("POST", path, invalid).status_code == 422
    assert not calls
    response = ada.request("POST", path, body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    ticket = response.json()
    assert ticket["fields"]["key"] == f"stacks-staging/{workspace}/{ticket['upload_id']}.pdf"
    assert ticket["url"] == "https://storage.invalid"
    assert len(calls) == 1
    assert ada.request("GET", f"/workspaces/{workspace}/stacks").json() == []


def test_pdf_signer_unavailable(ada: Person, monkeypatch: pytest.MonkeyPatch) -> None:
    from botocore.exceptions import NoCredentialsError

    from app.services.stacks_uploads import pdf_s3_client

    def unavailable(**kwargs: Any) -> None:
        raise NoCredentialsError()

    monkeypatch.setattr(pdf_s3_client(), "generate_presigned_post", unavailable)
    workspace = ada.workspace()
    response = ada.request(
        "POST", f"/workspaces/{workspace}/stacks/uploads", {"content_type": "application/pdf"}
    )
    assert response.status_code == 503
    assert response.json() == {"detail": "Upload signing unavailable"}


def test_complete_pdf_snapshot_and_retry(ada: Person, bob: Person, monkeypatch):
    from io import BytesIO

    import pymupdf

    from app.services import stacks_uploads

    workspace = ada.workspace()
    upload_id = uuid.uuid4()
    url = f"/workspaces/{workspace}/stacks/uploads/{upload_id}/complete"
    reads = []
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40, 40), "First page")
        doc.new_page().insert_text((40, 40), "Second page")
        data = doc.tobytes()

    class Storage:
        def get_object(self, *, Bucket, Key):
            reads.append(Key)
            return {"ContentLength": len(data), "Body": BytesIO(data)}

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Storage())
    assert bob.request("POST", url, {"title": "Mine"}).status_code == 404
    assert not reads
    created = ada.request("POST", url, {"title": "Field notes"})
    assert created.status_code == 201, created.text
    source = created.json()
    assert source["kind"] == "pdf" and source["title"] == "Field notes"
    assert "First page" in source["text"] and "Second page" in source["text"]
    assert source["chunk_count"] > 0
    # The import starts indexing in the background (tests/test_stacks_index.py),
    # and with no VOYAGE_API_KEY here it ends as failed before the next request.
    assert source["index_status"] == "pending"
    fetched = ada.request("GET", f"/stacks/{source['id']}").json()
    assert without_index(fetched) == without_index(source)
    assert fetched["index_status"] == "failed"
    retry = ada.request("POST", url, {"title": "Second title"})
    assert retry.status_code == 200
    assert without_index(retry.json()) == without_index(source)
    assert retry.json()["index_status"] == "failed"
    assert reads == [f"stacks-staging/{workspace}/{upload_id}.pdf"]


def test_failed_pdf_does_not_publish_source(ada: Person, monkeypatch):
    from io import BytesIO

    from botocore.exceptions import ClientError

    from app.services import stacks_uploads

    workspace = ada.workspace()
    url = f"/workspaces/{workspace}/stacks/uploads/{uuid.uuid4()}/complete"

    class Storage:
        def get_object(self, **kwargs):
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Storage())
    assert ada.request("POST", url, {"title": "Notes"}).status_code == 404
    monkeypatch.setattr(
        Storage, "get_object", lambda self, **kw: {"ContentLength": 1, "Body": BytesIO(b"x")}
    )
    assert ada.request("POST", url, {"title": "Notes"}).status_code == 422
    assert ada.request("GET", f"/workspaces/{workspace}/stacks").json() == []


def test_workspace_removal_during_pdf_read(ada: Person, db_engine: Engine, monkeypatch):
    from io import BytesIO

    import pymupdf

    from app.services import stacks_uploads

    workspace = ada.workspace()
    with pymupdf.open() as doc:
        doc.new_page().insert_text((30, 40), "PDF notes")
        data = doc.tobytes()

    class Storage:
        def get_object(self, **kwargs):
            with Session(db_engine) as other:
                other.exec(delete(Workspace).where(Workspace.public_id == uuid.UUID(workspace)))
                other.commit()
            return {"ContentLength": len(data), "Body": BytesIO(data)}

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Storage())
    result = ada.request(
        "POST",
        f"/workspaces/{workspace}/stacks/uploads/{uuid.uuid4()}/complete",
        {"title": "Notes"},
    )
    assert result.status_code == 404


def test_concurrent_pdf_completion_publishes_once(ada: Person, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO
    from threading import Barrier

    import pymupdf

    from app.services import stacks_uploads

    workspace = ada.workspace()
    url = f"/workspaces/{workspace}/stacks/uploads/{uuid.uuid4()}/complete"
    with pymupdf.open() as doc:
        doc.new_page().insert_text((30, 40), "Shared snapshot")
        data = doc.tobytes()
    barrier = Barrier(2, timeout=10)

    class Storage:
        def get_object(self, **kwargs):
            barrier.wait()
            return {"ContentLength": len(data), "Body": BytesIO(data)}

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Storage())
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(lambda title: ada.request("POST", url, {"title": title}), ["First", "Other"])
        )
    assert sorted(r.status_code for r in results) == [200, 201]
    # The loser may read the source before or after the winner's index task
    # (no VOYAGE_API_KEY here, so that task marks it failed).
    loser, winner = (r.json() for r in sorted(results, key=lambda r: r.status_code))
    assert without_index(loser) == without_index(winner)
    assert winner["index_status"] == "pending"
    assert loser["index_status"] in {"pending", "failed"}
    assert len(ada.request("GET", f"/workspaces/{workspace}/stacks").json()) == 1
