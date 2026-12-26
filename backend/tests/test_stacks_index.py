"""Indexing Stacks sources with Voyage embeddings (needs a migrated Postgres with pgvector).

Voyage is faked at the HTTP boundary with httpx.MockTransport: nothing here
touches the network. TestClient runs background tasks before it returns, so
a request that schedules indexing has finished indexing when it comes back.
"""

import hashlib
import json
import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import User, Workspace
from app.main import app
from app.services.stacks_embeddings import MODEL
from app.services.stacks_index import FAILED, NOT_CONFIGURED, get_embedding_transport, index_source

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .people import Person

pytestmark = pytest.mark.integration

SECRET_KEY = "test-only"
PROVIDER_SECRET = "sensitive-from-provider"


def vector_for(text_: str) -> list[float]:
    """A deterministic, nonzero 1024-float vector that differs per text."""
    first = (int(hashlib.sha256(text_.encode()).hexdigest()[:6], 16) % 997 + 1) / 1000
    return [first] + [0.5] * 1023


@dataclass
class FakeVoyage:
    """Records each embeddings request; answers with vectors or a planned failure."""

    requests: list[dict[str, Any]] = field(default_factory=list)
    # Request number (from 1) -> HTTP status to answer instead.
    failures: dict[int, int] = field(default_factory=dict)
    fail_all: int | None = None
    on_request: Any = None

    def serve(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append(body)
        if self.on_request is not None:
            self.on_request(len(self.requests))
        status = self.fail_all or self.failures.get(len(self.requests))
        if status:
            return httpx.Response(status, text=PROVIDER_SECRET)
        return httpx.Response(
            200,
            json={
                "model": body["model"],
                "data": [
                    {"index": i, "embedding": vector_for(t)} for i, t in enumerate(body["input"])
                ],
            },
        )

    @property
    def sent_texts(self) -> list[str]:
        return [t for body in self.requests for t in body["input"]]


@pytest.fixture
def voyage() -> FakeVoyage:
    return FakeVoyage()


@pytest.fixture
def with_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VOYAGE_API_KEY", SECRET_KEY)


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
def key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def client(key: SigningKey, db_engine: Engine, voyage: FakeVoyage) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[key]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_embedding_transport] = lambda: httpx.MockTransport(voyage.serve)
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def ada(client: TestClient, key: SigningKey, tag: str) -> Person:
    return Person(client, key.token(sub=f"ada-{tag}", email=f"ada-{tag}@example.com"))


@pytest.fixture
def bob(client: TestClient, key: SigningKey, tag: str) -> Person:
    return Person(client, key.token(sub=f"bob-{tag}", email=f"bob-{tag}@example.com"))


def sections(count: int) -> str:
    """Text with one chunk per section: a heading starts a new chunk."""
    return "\n\n".join(f"# Part {n}\n\n" + " ".join([f"w{n}"] * 200) for n in range(count))


def add_source(person: Person, workspace: str, text_: str, title: str = "Notes") -> dict[str, Any]:
    response = person.request(
        "POST", f"/workspaces/{workspace}/stacks", {"kind": "text", "title": title, "text": text_}
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


def get(person: Person, source_id: str) -> dict[str, Any]:
    response = person.request("GET", f"/stacks/{source_id}")
    assert response.status_code == 200, response.text
    return dict(response.json())


def chunk_rows(engine: Engine, source_id: str) -> list[dict[str, Any]]:
    """Each chunk's text, model and vector (as text), in position order."""
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT c.id, c.text, c.embedding_model, c.embedding::text AS vector "
                "FROM stacks_chunk c JOIN stacks_source s ON s.id = c.source_id "
                "WHERE s.public_id = :id ORDER BY c.position"
            ),
            {"id": source_id},
        ).mappings()
        return [dict(row) for row in rows]


def internal_id(engine: Engine, source_id: str) -> int:
    with engine.connect() as connection:
        return int(
            connection.execute(
                text("SELECT id FROM stacks_source WHERE public_id = :id"), {"id": source_id}
            ).scalar_one()
        )


def test_adding_a_source_embeds_every_chunk_and_marks_it_indexed(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    created = add_source(ada, ada.workspace(), sections(40))

    assert created["chunk_count"] == 40
    assert [len(body["input"]) for body in voyage.requests] == [32, 8]
    assert {body["input_type"] for body in voyage.requests} == {"document"}
    assert {body["model"] for body in voyage.requests} == {MODEL}
    rows = chunk_rows(db_engine, created["id"])
    assert voyage.sent_texts == [row["text"] for row in rows]
    assert all(row["embedding_model"] == MODEL for row in rows)
    first = json.loads(rows[0]["vector"])
    assert first == pytest.approx(vector_for(rows[0]["text"]))
    fetched = get(ada, created["id"])
    assert fetched["index_status"] == "indexed"
    assert fetched["index_error"] is None
    assert fetched["indexed_at"]


def test_list_and_read_show_index_status(ada: Person, voyage: FakeVoyage, with_key: None) -> None:
    workspace = ada.workspace()
    created = add_source(ada, workspace, "Some notes.")
    assert created["index_status"] == "pending"
    assert created["index_error"] is None and created["indexed_at"] is None

    listed = ada.request("GET", f"/workspaces/{workspace}/stacks").json()
    fetched = get(ada, created["id"])

    assert listed[0]["index_status"] == fetched["index_status"] == "indexed"
    assert listed[0]["index_error"] is fetched["index_error"] is None
    assert listed[0]["indexed_at"] == fetched["indexed_at"]
    assert fetched["indexed_at"] is not None


def test_without_a_key_the_source_is_saved_and_marked_failed(
    ada: Person, db_engine: Engine, voyage: FakeVoyage
) -> None:
    created = add_source(ada, ada.workspace(), sections(3))

    fetched = get(ada, created["id"])
    assert voyage.requests == []
    assert fetched["chunk_count"] == 3
    assert fetched["index_status"] == "failed"
    assert fetched["index_error"] == NOT_CONFIGURED
    assert fetched["indexed_at"] is None
    assert all(row["vector"] is None for row in chunk_rows(db_engine, created["id"]))


def test_voyage_error_marks_failed_and_keeps_chunks(
    ada: Person,
    db_engine: Engine,
    voyage: FakeVoyage,
    with_key: None,
    caplog: pytest.LogCaptureFixture,
) -> None:
    voyage.fail_all = 500
    caplog.set_level(logging.DEBUG)

    created = add_source(ada, ada.workspace(), sections(2) + "\n\n# Last\n\nsensitive-from-source")
    response = ada.request("GET", f"/stacks/{created['id']}")

    fetched = response.json()
    assert len(voyage.requests) == 1
    assert fetched["chunk_count"] == 3
    assert fetched["index_status"] == "failed"
    assert fetched["index_error"] == FAILED
    for secret in (PROVIDER_SECRET, SECRET_KEY):
        assert secret not in response.text
        assert secret not in caplog.text
    assert "sensitive-from-source" not in caplog.text


def test_a_failed_batch_keeps_earlier_batches(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    voyage.failures = {2: 429}

    created = add_source(ada, ada.workspace(), sections(40))

    rows = chunk_rows(db_engine, created["id"])
    assert [row["vector"] is not None for row in rows] == [True] * 32 + [False] * 8
    fetched = get(ada, created["id"])
    assert fetched["index_status"] == "failed"
    assert fetched["index_error"] == FAILED


def test_retry_embeds_only_missing_chunks(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    voyage.failures = {2: 429}
    created = add_source(ada, ada.workspace(), sections(40))
    voyage.requests.clear()
    voyage.failures = {}

    response = ada.request("POST", f"/stacks/{created['id']}/index")

    assert response.status_code == 202
    assert response.json()["id"] == created["id"]
    assert response.json()["index_status"] == "pending"
    assert response.json()["index_error"] is None
    rows = chunk_rows(db_engine, created["id"])
    assert voyage.sent_texts == [row["text"] for row in rows[32:]]
    assert all(row["vector"] is not None for row in rows)
    assert get(ada, created["id"])["index_status"] == "indexed"


def test_patch_embeds_only_new_chunks(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    created = add_source(ada, ada.workspace(), sections(4))
    before = {row["text"]: row["vector"] for row in chunk_rows(db_engine, created["id"])}
    voyage.requests.clear()

    edited = sections(4).replace("w2 w2", "w2 changed w2", 1)
    patched = ada.request("PATCH", f"/stacks/{created['id']}", {"text": edited})

    assert patched.status_code == 200
    assert patched.json()["index_status"] == "pending"
    after = chunk_rows(db_engine, created["id"])
    new_texts = [row["text"] for row in after if row["text"] not in before]
    assert len(new_texts) == 1
    assert voyage.sent_texts == new_texts
    for row in after:
        if row["text"] in before:
            assert row["vector"] == before[row["text"]]
        assert row["vector"] is not None
    assert get(ada, created["id"])["index_status"] == "indexed"

    voyage.requests.clear()
    renamed = ada.request("PATCH", f"/stacks/{created['id']}", {"title": "Renamed"})

    assert renamed.status_code == 200
    assert renamed.json()["index_status"] == "indexed"
    assert voyage.requests == []


def test_chunks_from_another_model_are_embedded_again(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    created = add_source(ada, ada.workspace(), sections(3))
    rows = chunk_rows(db_engine, created["id"])
    with db_engine.begin() as connection:
        connection.execute(
            text("UPDATE stacks_chunk SET embedding_model = 'older-model' WHERE id = :id"),
            {"id": rows[1]["id"]},
        )
    voyage.requests.clear()

    response = ada.request("POST", f"/stacks/{created['id']}/index")

    assert response.status_code == 202
    assert voyage.sent_texts == [rows[1]["text"]]
    assert chunk_rows(db_engine, created["id"])[1]["embedding_model"] == MODEL
    assert get(ada, created["id"])["index_status"] == "indexed"


def test_an_older_task_does_not_overwrite_a_newer_status(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None, monkeypatch: Any
) -> None:
    monkeypatch.delenv("VOYAGE_API_KEY")  # No key yet: adding it leaves it failed.
    created = add_source(ada, ada.workspace(), sections(3))
    monkeypatch.setenv("VOYAGE_API_KEY", SECRET_KEY)
    source_id = internal_id(db_engine, created["id"])

    def newer_edit(_: int) -> None:
        # While this task waits on Voyage, the text changes and a newer task owns the status.
        with db_engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE stacks_source SET content_hash = :hash, index_status = 'pending',"
                    " index_error = NULL WHERE id = :id"
                ),
                {"hash": "0" * 64, "id": source_id},
            )

    voyage.on_request = newer_edit
    index_source(source_id, httpx.MockTransport(voyage.serve))

    assert len(voyage.requests) == 1
    fetched = get(ada, created["id"])
    assert fetched["index_status"] == "pending"
    assert fetched["indexed_at"] is None


def test_index_is_404_for_another_users_source_and_unknown_ids(
    ada: Person, bob: Person, voyage: FakeVoyage, with_key: None
) -> None:
    created = add_source(ada, ada.workspace(), "Ada's notes.")
    voyage.requests.clear()

    theirs = bob.request("POST", f"/stacks/{created['id']}/index")
    unknown = ada.request("POST", f"/stacks/{uuid.uuid4()}/index")

    assert theirs.status_code == unknown.status_code == 404
    assert theirs.json() == unknown.json() == {"detail": "Source not found"}
    assert voyage.requests == []


def test_deleted_source_task_does_nothing(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    index_source(2_000_000_000, httpx.MockTransport(voyage.serve))
    assert voyage.requests == []

    created = add_source(ada, ada.workspace(), sections(3))
    source_id = internal_id(db_engine, created["id"])
    with db_engine.begin() as connection:
        connection.execute(
            text("UPDATE stacks_chunk SET embedding = NULL WHERE source_id = :id"),
            {"id": source_id},
        )

    def delete_source(_: int) -> None:
        with db_engine.begin() as connection:
            connection.execute(text("DELETE FROM stacks_source WHERE id = :id"), {"id": source_id})

    voyage.requests.clear()
    voyage.on_request = delete_source
    index_source(source_id, httpx.MockTransport(voyage.serve))

    assert len(voyage.requests) == 1
    assert ada.request("GET", f"/stacks/{created['id']}").status_code == 404


def test_a_stale_failure_does_not_overwrite_a_newer_success(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, monkeypatch: Any
) -> None:
    # Added without a key, so no chunk has a vector yet.
    created = add_source(ada, ada.workspace(), sections(3))
    monkeypatch.setenv("VOYAGE_API_KEY", SECRET_KEY)
    source_id = internal_id(db_engine, created["id"])
    newer = FakeVoyage()

    def newer_task_finishes_first(number: int) -> None:
        # Index again was chosen twice: the second task indexes everything
        # while the first still waits on a Voyage request that then fails.
        if number == 1:
            index_source(source_id, httpx.MockTransport(newer.serve))

    voyage.failures = {1: 500}
    voyage.on_request = newer_task_finishes_first
    response = ada.request("POST", f"/stacks/{created['id']}/index")

    assert response.status_code == 202
    assert len(voyage.requests) == 1 and len(newer.requests) == 1
    assert all(row["vector"] is not None for row in chunk_rows(db_engine, created["id"]))
    fetched = get(ada, created["id"])
    assert fetched["index_status"] == "indexed"
    assert fetched["index_error"] is None


def test_a_title_patch_does_not_start_indexing_while_a_task_runs(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    created = add_source(ada, ada.workspace(), sections(3))
    # As if a task were still embedding: pending, no vectors written yet.
    with db_engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE stacks_chunk SET embedding = NULL, embedding_model = NULL"
                " WHERE source_id = :id"
            ),
            {"id": internal_id(db_engine, created["id"])},
        )
        connection.execute(
            text("UPDATE stacks_source SET index_status = 'pending' WHERE public_id = :id"),
            {"id": created["id"]},
        )
    voyage.requests.clear()

    renamed = ada.request("PATCH", f"/stacks/{created['id']}", {"title": "Renamed"})

    assert renamed.status_code == 200
    assert renamed.json()["index_status"] == "pending"
    assert voyage.requests == []


def test_an_unexpected_error_marks_failed_without_details_in_logs(
    ada: Person,
    db_engine: Engine,
    voyage: FakeVoyage,
    with_key: None,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(_: int) -> None:
        raise RuntimeError(f"{PROVIDER_SECRET} {SECRET_KEY}")

    voyage.on_request = broken
    caplog.set_level(logging.DEBUG)

    created = add_source(ada, ada.workspace(), sections(2))

    fetched = get(ada, created["id"])
    assert fetched["index_status"] == "failed"
    assert fetched["index_error"] == FAILED
    assert "RuntimeError" in caplog.text
    for secret in (PROVIDER_SECRET, SECRET_KEY):
        assert secret not in caplog.text


def staged_pdf(monkeypatch: pytest.MonkeyPatch, data: bytes) -> list[str]:
    """Serve one staged PDF from a fake S3; return the keys that were read."""
    from io import BytesIO

    from app.services import stacks_uploads

    reads: list[str] = []

    class Storage:
        def get_object(self, *, Bucket: str, Key: str) -> dict[str, Any]:
            reads.append(Key)
            return {"ContentLength": len(data), "Body": BytesIO(data)}

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Storage())
    return reads


def pdf_with(*pages: str) -> bytes:
    import pymupdf

    with pymupdf.open() as doc:
        for page in pages:
            doc.new_page().insert_text((40, 40), page)
        return bytes(doc.tobytes())


def complete_url(workspace: str, upload_id: uuid.UUID) -> str:
    return f"/workspaces/{workspace}/stacks/uploads/{upload_id}/complete"


def test_imported_pdf_is_embedded_and_marked_indexed(
    ada: Person,
    db_engine: Engine,
    voyage: FakeVoyage,
    with_key: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    staged_pdf(monkeypatch, pdf_with("First page", "Second page"))

    created = ada.request("POST", complete_url(ada.workspace(), uuid.uuid4()), {"title": "Notes"})

    assert created.status_code == 201, created.text
    source = created.json()
    assert source["index_status"] == "pending"
    rows = chunk_rows(db_engine, source["id"])
    assert rows and all(row["vector"] is not None for row in rows)
    assert all(row["embedding_model"] == MODEL for row in rows)
    assert {body["input_type"] for body in voyage.requests} == {"document"}
    assert voyage.sent_texts == [row["text"] for row in rows]
    fetched = get(ada, source["id"])
    assert fetched["index_status"] == "indexed"
    assert fetched["index_error"] is None
    assert fetched["indexed_at"]


def test_retrying_an_import_starts_no_second_index(
    ada: Person, voyage: FakeVoyage, with_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    staged_pdf(monkeypatch, pdf_with("Field notes"))
    url = complete_url(ada.workspace(), uuid.uuid4())
    # The first task fails, so its chunks still lack vectors: a task started by
    # the retry would have work to do, send a request and mark the source indexed.
    voyage.fail_all = 503
    first = ada.request("POST", url, {"title": "Notes"})
    assert first.status_code == 201, first.text
    assert get(ada, first.json()["id"])["index_status"] == "failed"
    sent = len(voyage.requests)
    assert sent > 0
    voyage.fail_all = None

    retry = ada.request("POST", url, {"title": "Notes again"})

    assert retry.status_code == 200, retry.text
    assert retry.json()["id"] == first.json()["id"]
    assert len(voyage.requests) == sent
    after = get(ada, first.json()["id"])
    assert after["index_status"] == "failed"
    assert after["index_error"] == FAILED


def test_imported_pdf_without_a_key_is_saved_and_marked_failed(
    ada: Person, db_engine: Engine, voyage: FakeVoyage, monkeypatch: pytest.MonkeyPatch
) -> None:
    staged_pdf(monkeypatch, pdf_with("Field notes"))

    created = ada.request("POST", complete_url(ada.workspace(), uuid.uuid4()), {"title": "Notes"})

    assert created.status_code == 201, created.text
    fetched = ada.request("GET", f"/stacks/{created.json()['id']}")
    assert voyage.requests == []
    assert fetched.json()["index_status"] == "failed"
    assert fetched.json()["index_error"] == NOT_CONFIGURED
    assert fetched.json()["indexed_at"] is None
    assert all(row["vector"] is None for row in chunk_rows(db_engine, created.json()["id"]))
    for response in (created, fetched):
        assert SECRET_KEY not in response.text


def test_failed_import_starts_no_index(
    ada: Person, voyage: FakeVoyage, with_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    from botocore.exceptions import ClientError

    from app.services import stacks_uploads

    workspace = ada.workspace()
    staged_pdf(monkeypatch, b"This is not a PDF")
    unreadable = ada.request("POST", complete_url(workspace, uuid.uuid4()), {"title": "Notes"})

    class Missing:
        def get_object(self, **kwargs: Any) -> dict[str, Any]:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")

    monkeypatch.setattr(stacks_uploads, "pdf_s3_client", lambda: Missing())
    missing = ada.request("POST", complete_url(workspace, uuid.uuid4()), {"title": "Notes"})

    assert unreadable.status_code == 422
    assert missing.status_code == 404
    assert ada.request("GET", f"/workspaces/{workspace}/stacks").json() == []
    assert voyage.requests == []
