"""Compose searching Stacks as well as reading the picked sources (needs a migrated Postgres).

Claude is replaced by recorded responses and Voyage by tests/voyage_fakes.py.
Vectors are written straight into the chunks, so each test chooses what
search finds. Nothing here touches the network.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import hashlib
import json
from collections.abc import Iterator
from typing import Any

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlmodel import Session

from app.auth import JwksCache, get_jwks_cache
from app.db.models import ProposedChange
from app.main import app
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory
from app.services.compose_prompt import INSTRUCTIONS, doc_context
from app.services.stacks_embeddings import DIMENSIONS, MODEL
from app.services.stacks_index import get_embedding_transport

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .claude_fakes import ClaudeRecorder, sse_fixture
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    BLOCKS,
    PROMPT,
    ada,
    add_source,
    compose,
    new_doc,
    person,
    recorder,
    signing_key,
    stored,
    tag,
)
from .test_compose_stream import read_events
from .voyage_fakes import FakeVoyage

pytestmark = pytest.mark.integration

QUERY_VECTOR = [1.0] + [0.0] * (DIMENSIONS - 1)
EPHEMERAL = {"type": "ephemeral"}


def near(rank: int) -> list[float]:
    """A vector whose cosine distance to QUERY_VECTOR grows with rank."""
    return [1.0, rank * 0.1] + [0.0] * (DIMENSIONS - 2)


@pytest.fixture
def voyage() -> FakeVoyage:
    return FakeVoyage(query_vector=QUERY_VECTOR)


@pytest.fixture
def client(
    signing_key: SigningKey, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage
) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[signing_key]))
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    app.dependency_overrides[get_embedding_transport] = voyage.transport
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def with_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VOYAGE_API_KEY", "test-only")


def indexed(db_engine: Engine, source: dict[str, Any], rank: int) -> dict[str, Any]:
    """Give every chunk of `source` a current-model vector at `rank` from the query."""
    with Session(db_engine) as session:
        session.execute(
            text(
                "UPDATE stacks_chunk SET embedding = CAST(:vector AS vector), embedding_model = :model"
                " WHERE source_id = (SELECT id FROM stacks_source WHERE public_id = :source)"
            ),
            {"vector": str(near(rank)), "model": MODEL, "source": source["id"]},
        )
        session.commit()
    return source


def body(recorder: ClaudeRecorder) -> dict[str, Any]:
    return dict(json.loads(recorder.requests[-1].content))


def found_of(recorder: ClaudeRecorder) -> list[dict[str, Any]]:
    content = body(recorder)["messages"][0]["content"]
    assert len(content) == 3, "expected doc, found passages and prompt"
    return list(json.loads(content[1]["text"])["found"])


def test_found_passages_go_after_the_docs_cache_breakpoint_before_the_prompt(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    found = indexed(db_engine, add_source(ada, workspace, "Rivers", "The Rhine meets the sea."), 1)
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"])

    assert response.status_code == 201, response.text
    sent = body(recorder)
    assert sent["system"] == [{"type": "text", "text": INSTRUCTIONS}]
    doc_part, found_part, prompt_part = sent["messages"][0]["content"]
    assert doc_part == {
        "type": "text",
        "text": doc_context("Notes", BLOCKS),
        "cache_control": EPHEMERAL,
    }
    assert "cache_control" not in found_part
    assert json.loads(found_part["text"]) == {
        "found": [
            {
                "source_id": found["id"],
                "title": "Rivers",
                "ref": "c1",
                "text": "The Rhine meets the sea.",
            }
        ]
    }
    assert prompt_part == {"type": "text", "text": PROMPT}
    queries = [r for r in voyage.requests if r["input_type"] == "query"]
    assert [q["input"] for q in queries] == [[PROMPT]]


def test_found_chunks_get_refs_after_the_picked_ones(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = add_source(ada, workspace, "Picked", "# One\n\nAlpha.\n\n# Two\n\nBeta.")
    near_one = indexed(db_engine, add_source(ada, workspace, "Near", "Gamma."), 1)
    far_one = indexed(db_engine, add_source(ada, workspace, "Far", "Delta."), 4)
    recorder.queue(sse_fixture("stream_compose"))

    assert compose(ada, doc["id"], source_ids=[picked["id"]]).status_code == 201

    sources = json.loads(body(recorder)["system"][1]["text"])["sources"]
    assert [c["ref"] for c in sources[0]["chunks"]] == ["c1", "c2"]
    assert [(f["source_id"], f["ref"]) for f in found_of(recorder)] == [
        (near_one["id"], "c3"),
        (far_one["id"], "c4"),
    ]


def test_picked_sources_are_never_also_sent_as_found(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = indexed(db_engine, add_source(ada, workspace, "Picked", "Closest of all."), 0)
    other = indexed(db_engine, add_source(ada, workspace, "Other", "Further away."), 3)
    recorder.queue(sse_fixture("stream_compose"))

    assert compose(ada, doc["id"], source_ids=[picked["id"]]).status_code == 201

    assert [f["source_id"] for f in found_of(recorder)] == [other["id"]]
    assert body(recorder)["messages"][0]["content"][1]["text"].count("Closest of all.") == 0


def test_the_proposed_changes_sources_list_picked_and_found_sources(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = add_source(ada, workspace, "Picked", "Compose proposes.")
    found = indexed(
        db_engine, add_source(ada, workspace, "Found", "# A\n\nOne part.\n\n# B\n\nAnother."), 1
    )
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"], source_ids=[picked["id"]])

    assert response.status_code == 201, response.text
    assert len(found_of(recorder)) == 2
    whole = "# A\n\nOne part.\n\n# B\n\nAnother."
    expected = sorted(
        [
            {"id": picked["id"], "content_hash": hashlib.sha256(b"Compose proposes.").hexdigest()},
            {"id": found["id"], "content_hash": hashlib.sha256(whole.encode()).hexdigest()},
        ],
        key=lambda item: item["id"],
    )
    session_id = response.json()["session"]["id"]
    assert stored(db_engine, session_id, ProposedChange.sources) == [expected] * 3


def test_without_voyage_the_request_is_exactly_as_before(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage
) -> None:
    # No VOYAGE_API_KEY: search can't run, so Compose reads the picked sources only.
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = add_source(ada, workspace, "Picked", "Compose proposes.")
    indexed(db_engine, add_source(ada, workspace, "Other", "Not sent."), 0)
    recorder.queue(sse_fixture("stream_compose"))

    assert compose(ada, doc["id"], source_ids=[picked["id"]]).status_code == 201

    sent = body(recorder)
    assert sent["system"][1] == {
        "type": "text",
        "text": json.dumps(
            {
                "sources": [
                    {
                        "id": picked["id"],
                        "title": "Picked",
                        "chunks": [{"ref": "c1", "text": "Compose proposes."}],
                    }
                ]
            },
            ensure_ascii=False,
        ),
        "cache_control": EPHEMERAL,
    }
    assert sent["messages"] == [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": doc_context("Notes", BLOCKS), "cache_control": EPHEMERAL},
                {"type": "text", "text": PROMPT},
            ],
        }
    ]
    assert "Not sent." not in recorder.requests[-1].content.decode()
    assert [r for r in voyage.requests if r["input_type"] == "query"] == []


def test_a_search_failure_never_fails_the_prompt(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    indexed(db_engine, add_source(ada, workspace, "Other", "Not sent."), 0)
    voyage.fail_all = 503
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"])

    assert response.status_code == 201, response.text
    assert len(body(recorder)["messages"][0]["content"]) == 2
    assert "Not sent." not in recorder.requests[-1].content.decode()


def test_the_stream_route_searches_too(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    found = indexed(db_engine, add_source(ada, workspace, "Rivers", "The Rhine meets the sea."), 1)
    recorder.queue(sse_fixture("stream_compose"))

    with ada.client.stream(
        "POST",
        f"/docs/{doc['id']}/compose/stream",
        json={"prompt": PROMPT},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        events, _ = read_events(response)

    assert events[-1][0] == "done"
    assert [f["source_id"] for f in found_of(recorder)] == [found["id"]]


def test_search_never_reaches_another_workspace(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    doc = new_doc(ada, ada.workspace())
    indexed(db_engine, add_source(ada, ada.workspace("Elsewhere"), "Elsewhere", "Not sent."), 0)
    recorder.queue(sse_fixture("stream_compose"))

    assert compose(ada, doc["id"]).status_code == 201

    assert len(body(recorder)["messages"][0]["content"]) == 2
    assert "Not sent." not in recorder.requests[-1].content.decode()


def test_no_saved_key_or_another_users_doc_never_reaches_voyage_from_compose_or_ask(
    ada: Person,
    client: TestClient,
    signing_key: SigningKey,
    tag: str,
    recorder: ClaudeRecorder,
    db_engine: Engine,
    voyage: FakeVoyage,
    with_key: None,
) -> None:
    # Search runs only after the doc's owner and their key are checked: a 404 or
    # 409 costs no Voyage query and leaks nothing from the workspace.
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    indexed(db_engine, add_source(ada, workspace, "Rivers", "The Rhine meets the sea."), 0)
    eve = person(client, signing_key, tag, "eve")
    voyage.requests.clear()

    ask = {"question": "What flows?"}
    assert compose(eve, doc["id"]).status_code == 404
    assert eve.request("POST", f"/docs/{doc['id']}/ask/stream", ask).status_code == 404
    keyless = person(client, signing_key, tag, "kim")
    kims = keyless.workspace()
    own = new_doc(keyless, kims)
    indexed(db_engine, add_source(keyless, kims, "Kim's", "Indexed too."), 0)
    voyage.requests.clear()
    assert compose(keyless, own["id"]).status_code == 409
    assert keyless.request("POST", f"/docs/{own['id']}/ask/stream", ask).status_code == 409

    assert [r for r in voyage.requests if r["input_type"] == "query"] == []
    assert recorder.requests == []


@pytest.mark.parametrize("route", ["compose", "compose/stream", "ask/stream"])
def test_the_routes_hold_no_database_connection_while_voyage_works(
    ada: Person,
    recorder: ClaudeRecorder,
    db_engine: Engine,
    voyage: FakeVoyage,
    with_key: None,
    route: str,
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    indexed(db_engine, add_source(ada, workspace, "Rivers", "The Rhine meets the sea."), 0)
    recorder.queue(sse_fixture("stream_ask_cited" if route.startswith("ask") else "stream_compose"))
    checked_out: list[int] = []
    voyage.on_request = lambda _n: checked_out.append(db_engine.pool.checkedout())  # type: ignore[attr-defined]
    body = {"question": "What flows?"} if route.startswith("ask") else {"prompt": PROMPT}

    with ada.client.stream(
        "POST",
        f"/docs/{doc['id']}/{route}",
        json=body,
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        response.read()

    assert response.status_code in (200, 201), response.text
    assert voyage.input_types == ["document", "query"], voyage.input_types
    assert checked_out == [0]
