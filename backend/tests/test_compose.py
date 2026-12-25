"""Compose proposing doc changes, through the HTTP API (needs a migrated Postgres).

Claude is replaced by recorded responses (tests/fixtures/claude/stream_compose*.sse),
whose block ids match the doc each test creates.
"""

import hashlib
import json
import logging
import uuid
from collections.abc import Iterator
from typing import Any

import httpx2
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, text
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import ComposeSession, ProposedChange, StacksSource, User, Workspace
from app.main import app
from app.services import compose as compose_service
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory
from app.services.compose_prompt import ChunkRef

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .claude_fakes import ClaudeRecorder, fixture, not_retried, sse_fixture, text_stream
from .people import Person

pytestmark = pytest.mark.integration

KEY = "sk-ant-api03-compose-integration-not-real-0123456789Ab12"
PROMPT = "Shorten the intro and add a section on Compose."

B1 = "0b6e1f2a-0000-4000-8000-000000000001"
B2 = "0b6e1f2a-0000-4000-8000-000000000002"
B3 = "0b6e1f2a-0000-4000-8000-000000000003"
INTRO = (
    "# Intro\n\nQuire keeps your sources in Stacks. "
    "It has many, many features, described here at length.\n\nRead on."
)
QUOTE = "It has many, many features, described here at length."
BLOCKS = [
    {"id": B1, "type": "text", "markdown": INTRO},
    {"id": B2, "type": "text", "markdown": "## Ask\n\nAsk about them in the margin."},
    {"id": B3, "type": "image", "src": "https://example.com/chart.png", "alt": "A chart"},
]

UNUSABLE = "Compose couldn't propose a change this time. Try again."
BUSY = "Claude is busy right now. Try again in a moment."
NO_KEY = "Add your Claude API key in settings to use AI."


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A marker for this test's users. Their workspaces (and everything in them) go after."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
        session.exec(delete(Workspace).where(col(Workspace.user_id).in_(user_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{value}%")))
        session.commit()


@pytest.fixture
def signing_key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def client(
    signing_key: SigningKey, recorder: ClaudeRecorder, db_engine: Engine
) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[signing_key]))
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    yield TestClient(app)
    app.dependency_overrides.clear()


def person(client: TestClient, signing_key: SigningKey, tag: str, who: str) -> Person:
    return Person(client, signing_key.token(sub=f"{who}-{tag}", email=f"{who}-{tag}@example.com"))


def save_key(who: Person, recorder: ClaudeRecorder) -> None:
    # Saving checks the key with Claude once; that request isn't Compose's.
    recorder.queue(fixture("models_list"))
    response = who.request("PUT", "/me/api-keys/anthropic", {"api_key": KEY})
    assert response.status_code == 200, response.text
    recorder.requests.clear()


@pytest.fixture
def ada(client: TestClient, signing_key: SigningKey, tag: str, recorder: ClaudeRecorder) -> Person:
    ada = person(client, signing_key, tag, "ada")
    save_key(ada, recorder)
    return ada


@pytest.fixture
def bob(client: TestClient, signing_key: SigningKey, tag: str, recorder: ClaudeRecorder) -> Person:
    bob = person(client, signing_key, tag, "bob")
    save_key(bob, recorder)
    return bob


def new_doc(who: Person, workspace: str | None = None) -> dict[str, Any]:
    return who.create_doc(workspace or who.workspace(), {"title": "Notes", "blocks": BLOCKS})


def add_source(who: Person, workspace: str, title: str, text: str) -> dict[str, Any]:
    response = who.request(
        "POST", f"/workspaces/{workspace}/stacks", {"kind": "text", "title": title, "text": text}
    )
    assert response.status_code == 201, response.text
    return dict(response.json())


def compose(who: Person, doc_id: str, **body: Any) -> Any:
    return who.request("POST", f"/docs/{doc_id}/compose", {"prompt": PROMPT, **body})


def sent(recorder: ClaudeRecorder) -> str:
    """Everything the last Claude request carried, as text."""
    return recorder.requests[-1].content.decode()


def counts(engine: Engine) -> tuple[int, int]:
    with Session(engine) as session:
        sessions = session.exec(select(func.count(col(ComposeSession.id)))).one()
        changes = session.exec(select(func.count(col(ProposedChange.id)))).one()
    return sessions, changes


def stored(engine: Engine, session_id: str, column: Any) -> list[Any]:
    """One column of a session's stored changes, in order."""
    with Session(engine) as session:
        return list(
            session.exec(
                select(column)
                .join(ComposeSession, ComposeSession.id == ProposedChange.session_id)  # type: ignore[arg-type]
                .where(ComposeSession.public_id == uuid.UUID(session_id))
                .order_by(col(ProposedChange.position))
            ).all()
        )


def test_compose_proposes_changes_and_leaves_the_doc_alone(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"])

    assert response.status_code == 201, response.text
    result = response.json()
    assert result["message"].startswith("I shortened the intro")
    assert result["session"]["doc_id"] == doc["id"]
    changes = result["changes"]
    assert [c["kind"] for c in changes] == ["edit_text", "insert_block", "delete_block"]
    assert [c["summary"] for c in changes] == [
        "Intro shortened",
        "Compose section added",
        "Chart removed",
    ]
    assert [c["position"] for c in changes] == [0, 1, 2]
    for change in changes:
        assert change["prompt"] == PROMPT
        assert change["status"] == "proposed"
        assert change["base_revision"] == doc["revision"]
        assert change["session_id"] == result["session"]["id"]
        assert change["doc_id"] == doc["id"]
        assert change["decided_at"] is None
        assert change["change"]["kind"] == change["kind"]

    edit = changes[0]["change"]
    start = INTRO.index(QUOTE)
    assert edit["anchor"] == {
        "block_id": B1,
        "start": start,
        "end": start + len(QUOTE),
        "quote": QUOTE,
        "prefix": INTRO[start - 32 : start],
        "suffix": INTRO[start + len(QUOTE) : start + len(QUOTE) + 32],
    }
    assert edit["markdown"] == "It builds read-first docs from them."
    insert = changes[1]["change"]
    assert insert["after_block_id"] == B2
    assert insert["block"]["type"] == "text"
    assert insert["block"]["markdown"].startswith("## Compose")
    assert insert["block"]["id"] not in {B1, B2, B3}
    assert changes[2]["change"] == {"kind": "delete_block", "block_id": B3}

    # One request, and the doc is exactly as it was.
    assert len(recorder.requests) == 1
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc


def test_the_model_is_recorded(ada: Person, recorder: ClaudeRecorder, db_engine: Engine) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))

    session_id = compose(ada, doc["id"]).json()["session"]["id"]

    assert stored(db_engine, session_id, ProposedChange.model) == ["claude-opus-5-5"] * 3


def test_a_fallback_model_is_recorded_as_the_one_that_wrote_the_change(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    output = {
        "message": "Added one.",
        "changes": [
            {
                "kind": "insert_block",
                "after_block_id": B2,
                "markdown": "New.",
                "sources": [],
                "summary": "Added",
            }
        ],
    }
    recorder.queue(
        text_stream(json.dumps(output), model="claude-opus-4-8", fallback_from="claude-opus-5-5")
    )

    response = compose(ada, doc["id"])

    assert response.status_code == 201, response.text
    session_id = response.json()["session"]["id"]
    assert stored(db_engine, session_id, ProposedChange.model) == ["claude-opus-4-8"]


def test_only_picked_sources_are_sent(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = add_source(ada, workspace, "Picked", "Compose proposes; the writer decides.")
    other = add_source(ada, workspace, "Other", "Nothing from this one may reach Claude.")
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"], source_ids=[picked["id"]])

    assert response.status_code == 201, response.text
    body = sent(recorder)
    assert "Compose proposes; the writer decides." in body
    assert "Nothing from this one may reach Claude." not in body
    assert other["id"] not in body
    expected = [
        {
            "id": picked["id"],
            "content_hash": hashlib.sha256(b"Compose proposes; the writer decides.").hexdigest(),
        }
    ]
    # The read model doesn't show `sources` yet, so check what was stored.
    session_id = response.json()["session"]["id"]
    assert stored(db_engine, session_id, ProposedChange.sources) == [expected] * 3


def test_picked_sources_are_sent_as_numbered_chunks(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    first = add_source(ada, workspace, "First", "# One\n\nAlpha.\n\n# Two\n\nBeta.")
    second = add_source(ada, workspace, "Second", "Gamma.")
    picked = sorted([first, second], key=lambda source: source["id"])
    recorder.queue(sse_fixture("stream_compose"))

    response = compose(ada, doc["id"], source_ids=[second["id"], first["id"]])

    assert response.status_code == 201, response.text
    system = json.loads(recorder.requests[-1].content)["system"]
    chunks = {
        first["id"]: ["# One\n\nAlpha.", "# Two\n\nBeta."],
        second["id"]: ["Gamma."],
    }
    refs = iter(f"c{n}" for n in range(1, 4))
    assert json.loads(system[1]["text"]) == {
        "sources": [
            {
                "id": source["id"],
                "title": source["title"],
                "chunks": [{"ref": next(refs), "text": t} for t in chunks[source["id"]]],
            }
            for source in picked
        ]
    }


def test_chunk_refs_name_each_sent_chunk(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    first = add_source(ada, workspace, "First", "# One\n\nAlpha.\n\n# Two\n\nBeta.")
    second = add_source(ada, workspace, "Second", "Gamma.")
    picked = sorted([first, second], key=lambda source: source["id"])
    with Session(db_engine) as session:
        rows = session.exec(
            select(StacksSource).where(
                col(StacksSource.public_id).in_([uuid.UUID(first["id"]), uuid.UUID(second["id"])])
            )
        ).all()
        texts, refs = compose_service.chunked_sources(session, list(rows))
    listed = [
        (source, chunk)
        for source in picked
        for chunk in ada.request("GET", f"/stacks/{source['id']}").json()["chunks"]
    ]
    assert len(listed) == 3
    assert refs == {
        f"c{n}": ChunkRef(
            chunk_id=uuid.UUID(chunk["id"]),
            source_id=uuid.UUID(source["id"]),
            content_hash=chunk["content_hash"],
        )
        for n, (source, chunk) in enumerate(listed, start=1)
    }
    assert [chunk.ref for text in texts for chunk in text.chunks] == ["c1", "c2", "c3"]


def test_a_source_with_no_chunks_sends_none(ada: Person, db_engine: Engine) -> None:
    workspace = ada.workspace()
    with Session(db_engine) as session:
        workspace_id = session.exec(
            select(Workspace.id).where(Workspace.public_id == uuid.UUID(workspace))
        ).one()
        source = StacksSource(
            workspace_id=workspace_id,
            kind="text",
            title="Bare",
            text="No chunks were made.",
            content_hash=hashlib.sha256(b"No chunks were made.").hexdigest(),
        )
        session.add(source)
        session.commit()
        session.refresh(source)
        texts, refs = compose_service.chunked_sources(session, [source])

    assert [(text.title, text.chunks) for text in texts] == [("Bare", ())]
    assert refs == {}


def test_without_sources_no_sources_are_sent(ada: Person, recorder: ClaudeRecorder) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    add_source(ada, workspace, "Unpicked", "Stays out of the request.")
    recorder.queue(sse_fixture("stream_compose"))

    assert compose(ada, doc["id"]).status_code == 201
    assert "Stays out of the request." not in sent(recorder)
    assert len(json.loads(recorder.requests[-1].content)["system"]) == 1


def test_session_id_adds_to_the_same_session(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"), sse_fixture("stream_compose"))

    first = compose(ada, doc["id"]).json()
    second = compose(ada, doc["id"], session_id=first["session"]["id"])

    assert second.status_code == 201, second.text
    assert second.json()["session"]["id"] == first["session"]["id"]
    assert [c["position"] for c in second.json()["changes"]] == [3, 4, 5]


def test_without_a_key_nothing_is_sent(
    client: TestClient, signing_key: SigningKey, tag: str, recorder: ClaudeRecorder
) -> None:
    cy = person(client, signing_key, tag, "cy")
    doc = new_doc(cy)

    response = compose(cy, doc["id"])

    assert response.status_code == 409
    assert response.json()["detail"] == NO_KEY
    assert recorder.requests == []


def test_a_source_from_another_workspace_or_user_is_not_found(
    ada: Person, bob: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    elsewhere = add_source(ada, ada.workspace("Elsewhere"), "Other workspace", "Not here.")
    bobs = add_source(bob, bob.workspace(), "Bob's", "Bob's notes.")

    for source in (elsewhere, bobs):
        response = compose(ada, doc["id"], source_ids=[source["id"]])
        assert response.status_code == 404
        assert response.json()["detail"] == "Source not found"
    assert compose(ada, doc["id"], source_ids=[str(uuid.uuid4())]).status_code == 404
    assert recorder.requests == []


def test_sources_over_the_limit_are_refused(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    # Inserted directly: chunking 400,000 characters through the API is slow.
    text = "word " * 40_001
    ids = []
    with Session(db_engine) as session:
        workspace_id = session.exec(
            select(Workspace.id).where(Workspace.public_id == uuid.UUID(workspace))
        ).one()
        for title in ("Long one", "Long two"):
            source = StacksSource(
                workspace_id=workspace_id,
                kind="text",
                title=title,
                text=text,
                content_hash=hashlib.sha256(text.encode()).hexdigest(),
            )
            session.add(source)
            session.flush()
            ids.append(str(source.public_id))
        session.commit()
    assert len(text) * 2 > 400_000

    too_long = compose(ada, doc["id"], source_ids=ids)
    too_many = compose(ada, doc["id"], source_ids=[str(uuid.uuid4()) for _ in range(21)])
    repeated = compose(ada, doc["id"], source_ids=[ids[0], ids[0]])

    assert too_long.status_code == 422
    assert too_long.json()["detail"] == (
        "These sources are too long to use together. Pick fewer sources."
    )
    assert too_many.status_code == 422
    assert repeated.status_code == 422
    assert recorder.requests == []


def test_unusable_changes_are_dropped(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    output = {
        "message": "Some of these fit.",
        "changes": [
            # Kept: the quote occurs once in a text block.
            {
                "kind": "edit_text",
                "block_id": B2,
                "quote": "in the margin",
                "replacement": "beside the text",
                "sources": [],
                "summary": "Wording changed",
            },
            # Dropped: "many" occurs twice, so it's ambiguous.
            {
                "kind": "edit_text",
                "block_id": B1,
                "quote": "many",
                "replacement": "lots of",
                "sources": [],
                "summary": "Ambiguous",
            },
            # Dropped: not in the doc.
            {
                "kind": "edit_text",
                "block_id": B1,
                "quote": "Not in the doc.",
                "replacement": "x",
                "sources": [],
                "summary": "Missing quote",
            },
            # Dropped: an image block has no text to edit.
            {
                "kind": "edit_text",
                "block_id": B3,
                "quote": "A chart",
                "replacement": "x",
                "sources": [],
                "summary": "Image edit",
            },
            # Dropped: unknown and malformed block ids.
            {"kind": "delete_block", "block_id": str(uuid.uuid4()), "summary": "Unknown"},
            {"kind": "delete_block", "block_id": "not-a-uuid", "summary": "Malformed"},
            {
                "kind": "insert_block",
                "after_block_id": str(uuid.uuid4()),
                "markdown": "New.",
                "sources": [],
                "summary": "Unknown anchor",
            },
            # Dropped: an empty summary fails validation.
            {"kind": "delete_block", "block_id": B3, "summary": "  "},
            # Kept: null means at the top.
            {
                "kind": "insert_block",
                "after_block_id": None,
                "markdown": "Top.",
                "sources": [],
                "summary": "Top",
            },
        ],
    }
    recorder.queue(text_stream(json.dumps(output)))

    response = compose(ada, doc["id"])

    assert response.status_code == 201, response.text
    changes = response.json()["changes"]
    assert [c["summary"] for c in changes] == ["Wording changed", "Top"]
    assert [c["position"] for c in changes] == [0, 1]
    assert changes[1]["change"]["after_block_id"] is None


def test_when_every_change_is_unusable_nothing_is_stored(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    before = counts(db_engine)
    recorder.queue(sse_fixture("stream_compose_unusable"))

    response = compose(ada, doc["id"])

    assert response.status_code == 502
    assert response.json()["detail"] == UNUSABLE
    assert counts(db_engine) == before


def test_no_changes_is_an_answer(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    recorder.queue(text_stream(json.dumps({"message": "It reads well already.", "changes": []})))

    response = compose(ada, doc["id"])

    assert response.status_code == 201
    assert response.json()["message"] == "It reads well already."
    assert response.json()["changes"] == []


def test_more_than_ten_changes_keeps_the_first_ten(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    changes = [
        {
            "kind": "insert_block",
            "after_block_id": B2,
            "markdown": f"P{i}.",
            "sources": [],
            "summary": f"P{i}",
        }
        for i in range(12)
    ]
    recorder.queue(text_stream(json.dumps({"message": "Many.", "changes": changes})))

    response = compose(ada, doc["id"])

    assert [c["summary"] for c in response.json()["changes"]] == [f"P{i}" for i in range(10)]


@pytest.mark.parametrize(
    ("reply", "detail"),
    [
        (not_retried(fixture("error_overloaded")), BUSY),
        (sse_fixture("stream_overloaded"), BUSY),
        (sse_fixture("stream_compose_max_tokens"), UNUSABLE),
        (sse_fixture("stream_refusal"), "Claude declined to answer this. Try rewording it."),
    ],
    ids=["overloaded", "overloaded-mid-stream", "max-tokens", "refusal"],
)
def test_claude_failure_stores_nothing(
    ada: Person,
    recorder: ClaudeRecorder,
    db_engine: Engine,
    reply: httpx2.Response,
    detail: str,
) -> None:
    doc = new_doc(ada)
    before = counts(db_engine)
    recorder.queue(reply)

    response = compose(ada, doc["id"])

    assert response.status_code == 502
    assert response.json()["detail"] == detail
    assert counts(db_engine) == before


def test_another_users_doc_or_session_is_not_found(
    ada: Person, bob: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))
    session_id = compose(ada, doc["id"]).json()["session"]["id"]
    recorder.requests.clear()

    on_doc = compose(bob, doc["id"])
    on_session = bob.request("GET", f"/compose/sessions/{session_id}")
    bobs_doc = new_doc(bob)
    into_session = compose(bob, bobs_doc["id"], session_id=session_id)

    assert on_doc.status_code == 404
    assert on_doc.json()["detail"] == "Doc not found"
    assert on_session.status_code == 404
    assert on_session.json()["detail"] == "Compose session not found"
    assert into_session.status_code == 404
    assert into_session.json()["detail"] == "Compose session not found"
    assert ada.request("GET", f"/compose/sessions/{uuid.uuid4()}").status_code == 404
    assert recorder.requests == []


def test_session_for_another_doc_is_not_found(ada: Person, recorder: ClaudeRecorder) -> None:
    first = new_doc(ada)
    second = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))
    session_id = compose(ada, first["id"]).json()["session"]["id"]
    recorder.requests.clear()

    response = compose(ada, second["id"], session_id=session_id)

    assert response.status_code == 404
    assert response.json()["detail"] == "Compose session not found"
    assert recorder.requests == []


def test_get_session_lists_its_changes_in_order(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"), sse_fixture("stream_compose"))
    first = compose(ada, doc["id"]).json()
    second = compose(ada, doc["id"], session_id=first["session"]["id"]).json()

    response = ada.request("GET", f"/compose/sessions/{first['session']['id']}")

    assert response.status_code == 200
    listed = response.json()
    assert listed["session"]["id"] == first["session"]["id"]
    assert listed["changes"] == first["changes"] + second["changes"]
    assert [c["position"] for c in listed["changes"]] == list(range(6))


@pytest.mark.parametrize(
    "prompt",
    ["", "   \n ", "x" * 4_001, "Shorten\x00 it"],
    ids=["empty", "whitespace", "too-long", "nul"],
)
def test_prompt_is_validated(ada: Person, recorder: ClaudeRecorder, prompt: str) -> None:
    doc = new_doc(ada)

    response = ada.request("POST", f"/docs/{doc['id']}/compose", {"prompt": prompt})

    assert response.status_code == 422
    assert recorder.requests == []


def test_prompt_is_stripped(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))

    response = ada.request("POST", f"/docs/{doc['id']}/compose", {"prompt": f"  {PROMPT}\n"})

    assert response.json()["changes"][0]["prompt"] == PROMPT
    content = json.loads(recorder.requests[-1].content)["messages"][0]["content"]
    assert content[-1] == {"type": "text", "text": PROMPT}


def test_deleting_the_doc_removes_its_sessions_and_changes(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))
    session_id = compose(ada, doc["id"]).json()["session"]["id"]

    assert ada.request("DELETE", f"/docs/{doc['id']}").status_code == 204

    assert ada.request("GET", f"/compose/sessions/{session_id}").status_code == 404
    with Session(db_engine) as session:
        internal = session.exec(
            select(ComposeSession.id).where(ComposeSession.public_id == uuid.UUID(session_id))
        ).first()
        assert internal is None
        orphans = session.exec(
            select(func.count(col(ProposedChange.id))).where(
                col(ProposedChange.session_id).not_in(select(ComposeSession.id))
            )
        ).one()
    assert orphans == 0


def test_logs_carry_no_key_prompt_or_text(
    ada: Person, recorder: ClaudeRecorder, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    source = add_source(ada, workspace, "Picked", "A sentence only the source has.")
    recorder.queue(sse_fixture("stream_compose_unusable"))

    compose(ada, doc["id"], source_ids=[source["id"]])

    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    for secret in (KEY, PROMPT, QUOTE, "A sentence only the source has.", "Wording changed"):
        assert secret not in ours


def test_no_transaction_is_open_while_claude_works(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))
    open_transactions: list[int] = []

    def client_after_checking(api_key: str) -> Any:
        # Built just before the call, so this sees what Claude would wait behind.
        with db_engine.connect() as connection:
            open_transactions.append(
                connection.execute(
                    text(
                        "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()"
                        " AND state LIKE 'idle in transaction%'"
                    )
                ).scalar_one()
            )
        return recorder.client(api_key)

    app.dependency_overrides[get_claude_client_factory] = lambda: client_after_checking

    assert compose(ada, doc["id"]).status_code == 201
    assert open_transactions == [0]
