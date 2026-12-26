"""Compose's changes name the Stacks chunks they draw on (SPEC §10, block sources).

Needs a migrated Postgres. Claude is replaced by synthetic structured output
(claude_fakes.text_stream), whose refs name the chunks of the picked sources.
"""

import json
import logging
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import Doc, DocVersion, ProposedChange, User, Workspace
from app.main import app
from app.schemas.docs import MAX_BLOCK_SOURCES
from app.services import compose_prompt
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory
from app.services.stacks_index import get_embedding_transport

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .claude_fakes import ClaudeRecorder, fixture, text_stream
from .people import Person
from .test_compose_search import QUERY_VECTOR, indexed
from .voyage_fakes import FakeVoyage

pytestmark = pytest.mark.integration

KEY = "sk-ant-api03-compose-sources-not-real-0123456789Ab12345"
B1 = "0b6e1f2a-0000-4000-8000-000000000001"
B2 = "0b6e1f2a-0000-4000-8000-000000000002"
B3 = "0b6e1f2a-0000-4000-8000-000000000003"
BLOCKS = [
    {"id": B1, "type": "text", "markdown": "# Intro\n\nQuire keeps your sources in Stacks."},
    {"id": B2, "type": "text", "markdown": "## Ask\n\nAsk about them in the margin."},
    {"id": B3, "type": "image", "src": "https://example.com/chart.png", "alt": "A chart"},
]
TEXT = "# One\n\nAlpha.\n\n# Two\n\nBeta.\n\n# Three\n\nGamma."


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
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def ada(db_engine: Engine, tag: str, recorder: ClaudeRecorder) -> Iterator[Person]:
    key = SigningKey(kid="key-1")
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[key]))
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    ada = Person(TestClient(app), key.token(sub=f"ada-{tag}", email=f"ada-{tag}@example.com"))
    recorder.queue(fixture("models_list"))
    assert ada.request("PUT", "/me/api-keys/anthropic", {"api_key": KEY}).status_code == 200
    recorder.requests.clear()
    yield ada
    app.dependency_overrides.clear()


def setup(ada: Person, text: str = TEXT) -> tuple[dict[str, Any], dict[str, Any], list[Any]]:
    """A doc, a picked source, and that source's chunks in order (refs c1, c2, ...)."""
    workspace = ada.workspace()
    doc = ada.create_doc(workspace, {"title": "Notes", "blocks": BLOCKS})
    response = ada.request(
        "POST", f"/workspaces/{workspace}/stacks", {"kind": "text", "title": "Src", "text": text}
    )
    assert response.status_code == 201, response.text
    source = response.json()
    chunks = ada.request("GET", f"/stacks/{source['id']}").json()["chunks"]
    return doc, source, chunks


def named(source: dict[str, Any], chunk: dict[str, Any]) -> dict[str, str]:
    return {
        "chunk_id": chunk["id"],
        "source_id": source["id"],
        "content_hash": chunk["content_hash"],
    }


def edit(sources: list[str], quote: str = "in the margin") -> dict[str, Any]:
    return {
        "kind": "edit_text",
        "block_id": B2,
        "quote": quote,
        "replacement": "beside the text",
        "sources": sources,
        "summary": "Wording changed",
    }


def insert(sources: list[str]) -> dict[str, Any]:
    return {
        "kind": "insert_block",
        "after_block_id": B1,
        "markdown": "Alpha and beta.",
        "sources": sources,
        "summary": "Section added",
    }


def compose(
    ada: Person,
    recorder: ClaudeRecorder,
    doc: dict[str, Any],
    source: dict[str, Any],
    *changes: Any,
) -> Any:
    recorder.queue(text_stream(json.dumps({"message": "Done.", "changes": list(changes)})))
    response = ada.request(
        "POST", f"/docs/{doc['id']}/compose", {"prompt": "Go.", "source_ids": [source["id"]]}
    )
    assert response.status_code == 201, response.text
    return response.json()


def accept(ada: Person, change_id: str, revision: int) -> dict[str, Any]:
    response = ada.request("POST", f"/compose/changes/{change_id}/accept", {"revision": revision})
    assert response.status_code == 200, response.text
    return dict(response.json())


def test_an_inserts_block_carries_the_chunks_its_refs_name(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, chunks = setup(ada)

    [change] = compose(ada, recorder, doc, source, insert(["c3", "c1"]))["changes"]

    assert change["change"]["block"]["sources"] == [
        named(source, chunks[2]),
        named(source, chunks[0]),
    ]
    applied = accept(ada, change["id"], doc["revision"])
    [new_block] = [b for b in applied["doc"]["blocks"] if b["id"] not in {B1, B2, B3}]
    assert new_block["sources"] == change["change"]["block"]["sources"]


def test_an_edit_carries_its_chunks_and_accepting_merges_them_existing_first(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, chunks = setup(ada)
    existing = [named(source, chunks[1]), named(source, chunks[0])]
    blocks = [{**BLOCKS[0]}, {**BLOCKS[1], "sources": existing}, BLOCKS[2]]
    patched = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": blocks}).json()

    [change] = compose(ada, recorder, patched, source, edit(["c1", "c3"]))["changes"]

    assert change["change"]["sources"] == [named(source, chunks[0]), named(source, chunks[2])]
    result = accept(ada, change["id"], patched["revision"])
    block = result["doc"]["blocks"][1]
    assert block["markdown"].endswith("beside the text.")
    assert block["sources"] == [*existing, named(source, chunks[2])]


def test_accepting_an_edit_without_sources_leaves_the_block_as_it_was(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, _ = setup(ada)

    [change] = compose(ada, recorder, doc, source, edit([]))["changes"]

    assert "sources" not in change["change"]
    block = accept(ada, change["id"], doc["revision"])["doc"]["blocks"][1]
    assert "sources" not in block


def test_unknown_refs_are_dropped_and_the_change_kept(
    ada: Person, recorder: ClaudeRecorder, caplog: pytest.LogCaptureFixture
) -> None:
    doc, source, chunks = setup(ada)
    caplog.set_level(logging.INFO)

    [change] = compose(ada, recorder, doc, source, insert(["c9", "c2", "nope", "C1", " c1"]))[
        "changes"
    ]

    assert change["change"]["block"]["sources"] == [named(source, chunks[1])]
    assert "dropped 4 unknown chunk refs" in caplog.text
    assert "nope" not in caplog.text


def test_repeats_are_removed_and_the_list_capped_at_32(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    text = "\n\n".join(f"# H{n}\n\nPart {n}." for n in range(MAX_BLOCK_SOURCES + 5))
    doc, source, chunks = setup(ada, text)
    assert len(chunks) > MAX_BLOCK_SOURCES
    refs = ["c2", "c2", "c1"] + [f"c{n}" for n in range(1, len(chunks) + 1)]

    [change] = compose(ada, recorder, doc, source, insert(refs))["changes"]

    got = change["change"]["block"]["sources"]
    assert len(got) == MAX_BLOCK_SOURCES
    assert got[:3] == [named(source, chunks[1]), named(source, chunks[0]), named(source, chunks[2])]
    assert len({item["chunk_id"] for item in got}) == MAX_BLOCK_SOURCES


def test_accepting_an_edit_caps_the_merged_sources_at_32(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    text = "\n\n".join(f"# H{n}\n\nPart {n}." for n in range(MAX_BLOCK_SOURCES + 5))
    doc, source, chunks = setup(ada, text)
    existing = [named(source, chunk) for chunk in chunks[:30]]
    blocks = [BLOCKS[0], {**BLOCKS[1], "sources": existing}, BLOCKS[2]]
    patched = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": blocks}).json()

    [change] = compose(ada, recorder, patched, source, edit(["c1", "c33", "c34", "c35"]))["changes"]

    block = accept(ada, change["id"], patched["revision"])["doc"]["blocks"][1]
    assert block["sources"] == [*existing, named(source, chunks[32]), named(source, chunks[33])]


def test_a_delete_has_no_sources(ada: Person, recorder: ClaudeRecorder) -> None:
    doc, source, _ = setup(ada)

    [change] = compose(
        ada, recorder, doc, source, {"kind": "delete_block", "block_id": B3, "summary": "Gone"}
    )["changes"]

    assert change["change"] == {"kind": "delete_block", "block_id": B3}


def test_history_keeps_the_applied_change_with_its_sources(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc, source, chunks = setup(ada)
    edited, inserted = compose(ada, recorder, doc, source, edit(["c2"]), insert(["c3"]))["changes"]

    revision = accept(ada, edited["id"], doc["revision"])["doc"]["revision"]
    accept(ada, inserted["id"], revision)

    with Session(db_engine) as session:
        versions = session.exec(
            select(DocVersion.change)
            .join(Doc, Doc.id == DocVersion.doc_id)  # type: ignore[arg-type]
            .where(Doc.public_id == uuid.UUID(doc["id"]))
            .order_by(col(DocVersion.revision))
        ).all()
    assert [v["kind"] for v in versions] == ["edit_text", "insert_block"]
    assert versions[0]["sources"] == [named(source, chunks[1])]
    assert versions[1]["block"]["sources"] == [named(source, chunks[2])]


def test_the_schema_sent_requires_sources_on_edits_and_inserts(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, _ = setup(ada)
    compose(ada, recorder, doc, source)

    schema = json.loads(recorder.requests[-1].content)["output_config"]["format"]["schema"]
    kinds = {
        item["properties"]["kind"]["enum"][0]: item
        for item in schema["properties"]["changes"]["items"]["anyOf"]
    }
    array_of_strings = {"type": "array", "items": {"type": "string"}}
    for name in ("edit_text", "insert_block"):
        assert kinds[name]["properties"]["sources"] == array_of_strings
        assert "sources" in kinds[name]["required"]
    assert "sources" not in kinds["delete_block"]["properties"]
    assert compose_prompt.OUTPUT_SCHEMA == schema


def test_a_change_without_the_sources_key_is_dropped(ada: Person, recorder: ClaudeRecorder) -> None:
    doc, source, _ = setup(ada)
    bare = {key: value for key, value in insert([]).items() if key != "sources"}

    result = compose(ada, recorder, doc, source, bare, edit([]))

    assert [c["kind"] for c in result["changes"]] == ["edit_text"]


def test_a_found_chunks_ref_names_that_chunk(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Search-found chunks get refs after the picked ones (c4 here) and map to
    # block sources the same way; a ref past the last one sent is still unknown.
    monkeypatch.setenv("VOYAGE_API_KEY", "test-only")
    app.dependency_overrides[get_embedding_transport] = FakeVoyage(
        query_vector=QUERY_VECTOR
    ).transport
    doc, source, _ = setup(ada)
    other = ada.request(
        "POST",
        f"/workspaces/{doc['workspace_id']}/stacks",
        {"kind": "text", "title": "Found", "text": "Delta."},
    ).json()
    indexed(db_engine, other, 1)
    [found_chunk] = ada.request("GET", f"/stacks/{other['id']}").json()["chunks"]

    [change] = compose(ada, recorder, doc, source, insert(["c4", "c5"]))["changes"]

    found = json.loads(
        json.loads(recorder.requests[-1].content)["messages"][0]["content"][1]["text"]
    )
    assert [f["ref"] for f in found["found"]] == ["c4"]
    assert change["change"]["block"]["sources"] == [named(other, found_chunk)]


# Accepting an edit drops the block's outdated chunks from the sources it cites.

CHANGED = "# One\n\nAlpha.\n\n# Two\n\nBeta, rewritten.\n\n# Three\n\nGamma."


def change_text(ada: Person, source: dict[str, Any], text: str) -> list[Any]:
    """Change a source's text for real, and return its chunks as they are now."""
    response = ada.request("PATCH", f"/stacks/{source['id']}", {"text": text})
    assert response.status_code == 200, response.text
    return list(ada.request("GET", f"/stacks/{source['id']}").json()["chunks"])


def add_source(ada: Person, workspace: str, title: str, text: str) -> tuple[dict[str, Any], Any]:
    response = ada.request(
        "POST", f"/workspaces/{workspace}/stacks", {"kind": "text", "title": title, "text": text}
    )
    assert response.status_code == 201, response.text
    source = response.json()
    return source, ada.request("GET", f"/stacks/{source['id']}").json()["chunks"]


def with_sources(ada: Person, doc: dict[str, Any], sources: list[dict[str, str]]) -> Any:
    blocks = [BLOCKS[0], {**BLOCKS[1], "sources": sources}, BLOCKS[2]]
    response = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": blocks})
    assert response.status_code == 200, response.text
    return response.json()


def accepted_sources(
    ada: Person, recorder: ClaudeRecorder, doc: dict[str, Any], source: dict[str, Any], refs: Any
) -> Any:
    [change] = compose(ada, recorder, doc, source, edit(refs))["changes"]
    block = accept(ada, change["id"], doc["revision"])["doc"]["blocks"][1]
    return block.get("sources")


def test_accepting_an_edit_that_cites_a_changed_source_drops_its_outdated_chunks(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, old = setup(ada)
    patched = with_sources(ada, doc, [named(source, old[1])])
    new = change_text(ada, source, CHANGED)
    assert new[1]["content_hash"] != old[1]["content_hash"]

    sources = accepted_sources(ada, recorder, patched, source, ["c2"])

    assert sources == [named(source, new[1])]
    got = ada.request("GET", f"/docs/{doc['id']}").json()["blocks"][1]["sources"]
    assert named(source, old[1]) not in got


def test_current_chunks_from_the_cited_source_stay(ada: Person, recorder: ClaudeRecorder) -> None:
    doc, source, old = setup(ada)
    patched = with_sources(ada, doc, [named(source, old[2]), named(source, old[1])])
    new = change_text(ada, source, CHANGED)
    # Unchanged text keeps its chunk.
    assert named(source, new[2]) == named(source, old[2])

    sources = accepted_sources(ada, recorder, patched, source, ["c2"])

    assert sources == [named(source, old[2]), named(source, new[1])]


def test_outdated_chunks_from_sources_the_edit_doesnt_cite_stay(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc, source, old = setup(ada)
    other, other_old = add_source(ada, doc["workspace_id"], "Other", TEXT)
    patched = with_sources(ada, doc, [named(other, other_old[1]), named(source, old[1])])
    change_text(ada, other, CHANGED)
    new = change_text(ada, source, CHANGED)

    sources = accepted_sources(ada, recorder, patched, source, ["c2"])

    assert sources == [named(other, other_old[1]), named(source, new[1])]


def test_chunks_of_a_removed_source_stay(ada: Person, recorder: ClaudeRecorder) -> None:
    doc, source, old = setup(ada)
    removed, removed_chunks = add_source(ada, doc["workspace_id"], "Removed", "Delta.")
    patched = with_sources(ada, doc, [named(removed, removed_chunks[0]), named(source, old[1])])
    assert ada.request("DELETE", f"/stacks/{removed['id']}").status_code == 204
    new = change_text(ada, source, CHANGED)

    sources = accepted_sources(ada, recorder, patched, source, ["c2"])

    assert sources == [named(removed, removed_chunks[0]), named(source, new[1])]


def test_an_edit_without_sources_drops_nothing(ada: Person, recorder: ClaudeRecorder) -> None:
    doc, source, old = setup(ada)
    patched = with_sources(ada, doc, [named(source, old[1])])
    change_text(ada, source, CHANGED)

    sources = accepted_sources(ada, recorder, patched, source, [])

    assert sources == [named(source, old[1])]


def test_a_block_left_with_no_sources_reads_as_before(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    # Every chunk the block had is outdated, so none of its own is left: it
    # carries the edit's chunks alone, in the usual shape.
    doc, source, old = setup(ada)
    patched = with_sources(ada, doc, [named(source, old[1]), named(source, old[0])])
    new = change_text(ada, source, "# Changed\n\nAll of it.")
    assert {c["content_hash"] for c in new}.isdisjoint({c["content_hash"] for c in old})

    sources = accepted_sources(ada, recorder, patched, source, ["c1"])

    assert sources == [named(source, new[0])]


def test_another_workspaces_chunks_never_count_as_current(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    # A change that names a source in another workspace (it can't come from
    # Compose, so it's written in directly) learns nothing about that source:
    # the block's entry from it stays, as a removed source's would.
    doc, source, old = setup(ada)
    elsewhere, elsewhere_chunks = add_source(ada, ada.workspace("Elsewhere"), "Far", "Delta.")
    outdated = {
        "chunk_id": str(uuid.uuid4()),
        "source_id": elsewhere["id"],
        "content_hash": "0" * 64,
    }
    patched = with_sources(ada, doc, [outdated])
    [change] = compose(ada, recorder, patched, source, edit(["c1"]))["changes"]
    with Session(db_engine) as session:
        row = session.exec(
            select(ProposedChange).where(ProposedChange.public_id == uuid.UUID(change["id"]))
        ).one()
        row.change = {
            **row.change,
            "sources": [*row.change["sources"], named(elsewhere, elsewhere_chunks[0])],
        }
        session.add(row)
        session.commit()

    block = accept(ada, change["id"], patched["revision"])["doc"]["blocks"][1]

    assert block["sources"] == [
        outdated,
        named(source, old[0]),
        named(elsewhere, elsewhere_chunks[0]),
    ]
