"""Text blocks may carry the Stacks chunks they came from (SPEC §10, block sources)."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import Doc, User, Workspace
from app.main import app
from app.schemas.docs import MAX_BLOCK_SOURCES, DocCreate, DocRead, TextBlock

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .people import Person

HASH = "a" * 64


def source(**fields: Any) -> dict[str, Any]:
    return {
        "chunk_id": str(uuid.uuid4()),
        "source_id": str(uuid.uuid4()),
        "content_hash": HASH,
        **fields,
    }


def text_block(**fields: Any) -> dict[str, Any]:
    return {"id": str(uuid.uuid4()), "type": "text", "markdown": "From a source.", **fields}


def test_a_block_without_sources_serializes_exactly_as_before() -> None:
    block = text_block()

    parsed = TextBlock.model_validate(block)

    assert parsed.sources == []
    assert parsed.model_dump(mode="json") == block
    assert "sources" not in parsed.model_dump_json()
    explicit = TextBlock.model_validate({**block, "sources": []})
    assert explicit.model_dump(mode="json") == block


def test_a_block_with_sources_round_trips() -> None:
    sources = [source(), source(content_hash="0123456789abcdef" * 4)]
    block = text_block(sources=sources)

    doc = DocCreate.model_validate({"title": "Notes", "blocks": [block]})

    assert doc.model_dump(mode="json")["blocks"] == [block]


def test_doc_read_leaves_out_empty_sources() -> None:
    now = "2026-12-25T00:00:00Z"
    read = DocRead.model_validate(
        {
            "id": str(uuid.uuid4()),
            "workspace_id": str(uuid.uuid4()),
            "title": "Notes",
            "revision": 1,
            "created_at": now,
            "updated_at": now,
            "blocks": [text_block()],
        }
    )

    assert "sources" not in read.model_dump(mode="json")["blocks"][0]


@pytest.mark.parametrize(
    "sources",
    [
        [source(content_hash="A" * 64)],
        [source(content_hash="a" * 63)],
        [source(content_hash="g" * 64)],
        [source() for _ in range(MAX_BLOCK_SOURCES + 1)],
        [source(chunk_id="not-a-uuid")],
        [{**source(), "extra": 1}],
        [{k: v for k, v in source().items() if k != "source_id"}],
    ],
    ids=["upper hash", "short hash", "not hex", "33 sources", "bad id", "extra key", "missing"],
)
def test_bad_sources_are_refused(sources: list[dict[str, Any]]) -> None:
    with pytest.raises(ValidationError):
        TextBlock.model_validate(text_block(sources=sources))


def test_repeated_chunk_ids_are_refused() -> None:
    one = source()

    with pytest.raises(ValidationError, match="chunk"):
        TextBlock.model_validate(text_block(sources=[one, {**one, "content_hash": "b" * 64}]))


def test_32_sources_are_fine() -> None:
    block = TextBlock.model_validate(
        text_block(sources=[source() for _ in range(MAX_BLOCK_SOURCES)])
    )

    assert len(block.sources) == MAX_BLOCK_SOURCES


# Through the HTTP API, against Postgres.


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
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
def ada(db_engine: Engine, tag: str) -> Iterator[Person]:
    key = SigningKey(kid="key-1")
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[key]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield Person(TestClient(app), key.token(sub=f"ada-{tag}", email=f"ada-{tag}@example.com"))
    app.dependency_overrides.clear()


@pytest.mark.integration
def test_stored_blocks_without_sources_are_unchanged(ada: Person, db_engine: Engine) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes", "blocks": [{"type": "text"}]})

    with Session(db_engine) as session:
        stored = session.exec(select(Doc).where(Doc.public_id == uuid.UUID(doc["id"]))).one()
    assert stored.blocks == [{"id": doc["blocks"][0]["id"], "type": "text", "markdown": ""}]
    assert doc["blocks"] == stored.blocks


@pytest.mark.integration
def test_patch_round_trips_a_blocks_sources(ada: Person) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes", "blocks": [text_block()]})
    sources = [source(), source()]
    block = {**doc["blocks"][0], "sources": sources}

    response = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": [block]})

    assert response.status_code == 200, response.text
    assert response.json()["blocks"] == [block]
    assert ada.request("GET", f"/docs/{doc['id']}").json()["blocks"] == [block]
    # The editor sends blocks back as they came, changing only markdown.
    edited = {**block, "markdown": "Rewritten by hand."}
    again = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": [edited]})
    assert again.json()["blocks"] == [edited]


@pytest.mark.integration
@pytest.mark.parametrize(
    "sources",
    [
        [source(content_hash="z" * 64)],
        [source() for _ in range(MAX_BLOCK_SOURCES + 1)],
    ],
    ids=["bad hash", "33 sources"],
)
def test_bad_sources_are_422(ada: Person, sources: list[dict[str, Any]]) -> None:
    doc = ada.create_doc(ada.workspace(), {"title": "Notes", "blocks": [text_block()]})

    response = ada.request(
        "PATCH", f"/docs/{doc['id']}", {"blocks": [{**doc["blocks"][0], "sources": sources}]}
    )

    assert response.status_code == 422


@pytest.mark.integration
def test_repeated_chunk_ids_are_422(ada: Person) -> None:
    one = source()

    response = ada.request(
        "POST",
        f"/workspaces/{ada.workspace()}/docs",
        {"title": "Notes", "blocks": [text_block(sources=[one, one])]},
    )

    assert response.status_code == 422
