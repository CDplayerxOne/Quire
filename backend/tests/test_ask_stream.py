"""Ask's streamed route, through the HTTP API (needs a migrated Postgres).

`POST /docs/{id}/ask/stream` checks the request and answers those errors as
plain HTTP. Then it streams server-sent events: progress, the answer's text as
it arrives, keep-alive comments, and one `done` or `error` at the end. Nothing
is stored.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import gc
import hashlib
import json
import logging
import socket
import threading
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import uvicorn
from cryptography.fernet import Fernet
from sqlalchemy import Engine, func, select, text
from sqlmodel import Session, SQLModel
from sqlmodel import select as sqlmodel_select

from app.db.models import StacksSource, Workspace
from app.main import app
from app.services import compose_events
from app.services.api_keys import KeyBox, get_key_box

from .auth_helpers import SigningKey
from .claude_fakes import ClaudeRecorder, blocks_stream, delayed, sse_fixture
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    B1,
    B3,
    BUSY,
    KEY,
    ada,
    add_source,
    bob,
    client,
    new_doc,
    person,
    recorder,
    signing_key,
    tag,
)
from .test_compose_stream import read_events, wait_for

pytestmark = pytest.mark.integration

QUESTION = "What does Stacks hold?"
SELECTED = "Quire keeps your sources in Stacks."
DECLINED = "Claude declined to answer this. Try rewording it."
DOC_TOO_LONG = (
    "This doc is too long for Compose. Move some sections into another doc, then try again."
)
QUOTE_GONE = (
    "The text you selected isn't in this doc any more. Reload the doc, then select it again."
)
QUOTE_NOT_TEXT = "Ask works on text. Select text in a paragraph, then try again."
# Two sections, so two chunks: the cited fixture cites up to two blocks of a document.
SOURCE_ONE = "# Holding\n\nStacks holds the sources you add.\n\n# Splitting\n\nOne more part."
SOURCE_TWO = "# Chunks\n\nEach source is split into chunks.\n\n# Hashes\n\nEach has a hash."

Event = tuple[str, Any]


def stream_path(doc_id: str) -> str:
    return f"/docs/{doc_id}/ask/stream"


def stream(who: Person, doc_id: str, **body: Any) -> tuple[Any, list[Event], int]:
    """Post to the stream route and read it to the end."""
    with who.client.stream(
        "POST",
        stream_path(doc_id),
        json={"question": QUESTION, **body},
        headers={"Authorization": f"Bearer {who.token}"},
    ) as response:
        events, keep_alives = read_events(response)
    return response, events, keep_alives


def row_counts(engine: Engine) -> dict[str, int]:
    """How many rows every table holds."""
    with Session(engine) as session:
        return {
            table.name: session.execute(select(func.count()).select_from(table)).scalar_one()
            for table in SQLModel.metadata.sorted_tables
        }


def two_sources(who: Person, workspace: str) -> list[dict[str, Any]]:
    """Two sources of two chunks each, in id order (the order Ask sends them)."""
    made = [
        add_source(who, workspace, "First", SOURCE_ONE),
        add_source(who, workspace, "Second", SOURCE_TWO),
    ]
    read = [who.request("GET", f"/stacks/{source['id']}").json() for source in made]
    for source in read:
        assert len(source["chunks"]) == 2
    return sorted(read, key=lambda source: source["id"])


def expected_citation(source: dict[str, Any], first: int, end: int) -> dict[str, Any]:
    chunks = source["chunks"][first:end]
    start, stop = chunks[0]["start"], chunks[-1]["end"]
    return {
        "source_id": source["id"],
        "source_title": source["title"],
        "chunk_ids": [chunk["id"] for chunk in chunks],
        "start": start,
        "end": stop,
        "excerpt": source["text"][start:stop],
    }


def test_streams_progress_text_then_a_cited_answer(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    sources = two_sources(ada, workspace)
    before = row_counts(db_engine)
    recorder.queue(sse_fixture("stream_ask_cited"))

    response, events, _ = stream(
        ada,
        doc["id"],
        source_ids=[s["id"] for s in reversed(sources)],
        quote={"block_id": B1, "text": SELECTED},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-accel-buffering"] == "no"
    names = [name for name, _ in events]
    assert events[:3] == [
        ("progress", {"step": "reading"}),
        ("progress", {"step": "thinking"}),
        ("progress", {"step": "writing"}),
    ]
    assert names[3:-1] == ["text"] * (len(names) - 4)
    streamed = "".join(data["text"] for name, data in events if name == "text")
    assert names[-1] == "done"
    done = events[-1][1]
    assert done == {
        "segments": [
            {"text": "Your notes say that ", "citations": []},
            {"text": "Stacks holds the sources you add", "citations": [0]},
            {"text": ", and ", "citations": []},
            {"text": "each source is split into chunks.", "citations": [1]},
        ],
        "citations": [
            expected_citation(sources[0], 0, 1),
            expected_citation(sources[1], 0, 2),
        ],
        "model": "claude-opus-5-6",
    }
    assert streamed == "".join(segment["text"] for segment in done["segments"])
    assert len(recorder.requests) == 1
    sent = json.loads(recorder.requests[0].content)
    question = sent["messages"][-1]["content"][-1]["text"]
    assert json.loads(question) == {"selected_text": SELECTED, "question": QUESTION}
    assert row_counts(db_engine) == before


def test_history_goes_back_and_the_quote_stays_with_the_first_question(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_ask_cited"))
    history = [{"question": "First?", "answer": "First answer."}]

    _, events, _ = stream(ada, doc["id"], quote={"block_id": B1, "text": SELECTED}, history=history)

    assert events[-1][0] == "done"
    messages = json.loads(recorder.requests[0].content)["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert json.loads(messages[0]["content"][-1]["text"]) == {
        "selected_text": SELECTED,
        "question": "First?",
    }
    assert messages[1]["content"][0]["text"] == "First answer."
    assert json.loads(messages[2]["content"][-1]["text"]) == {"question": QUESTION}


@dataclass
class Ctx:
    ada: Person
    bob: Person
    signing_key: SigningKey
    tag: str
    db_engine: Engine


Case = tuple[Person, str, dict[str, Any]]


def _no_key(ctx: Ctx) -> Case:
    cy = person(ctx.ada.client, ctx.signing_key, ctx.tag, "cy")
    return cy, new_doc(cy)["id"], {}


def _unreadable_key(ctx: Ctx) -> Case:
    # The key was saved with another encryption key, so it can't be read now.
    app.dependency_overrides[get_key_box] = lambda: KeyBox([Fernet.generate_key()])
    return ctx.ada, new_doc(ctx.ada)["id"], {}


def _foreign_source(ctx: Ctx) -> Case:
    source = add_source(ctx.bob, ctx.bob.workspace(), "Bob's", "Bob's notes.")
    return ctx.ada, new_doc(ctx.ada)["id"], {"source_ids": [source["id"]]}


def _another_users_doc(ctx: Ctx) -> Case:
    return ctx.bob, new_doc(ctx.ada)["id"], {}


def _too_many_sources(ctx: Ctx) -> Case:
    return ctx.ada, new_doc(ctx.ada)["id"], {"source_ids": [str(uuid.uuid4()) for _ in range(21)]}


def _sources_too_long(ctx: Ctx) -> Case:
    workspace = ctx.ada.workspace()
    doc = new_doc(ctx.ada, workspace)
    # Inserted directly: chunking 400,000 characters through the API is slow.
    long_text = "word " * 40_001
    ids = []
    with Session(ctx.db_engine) as session:
        workspace_id = session.exec(
            sqlmodel_select(Workspace.id).where(Workspace.public_id == uuid.UUID(workspace))
        ).one()
        for title in ("Long one", "Long two"):
            source = StacksSource(
                workspace_id=workspace_id,
                kind="text",
                title=title,
                text=long_text,
                content_hash=hashlib.sha256(long_text.encode()).hexdigest(),
            )
            session.add(source)
            session.flush()
            ids.append(str(source.public_id))
        session.commit()
    return ctx.ada, doc["id"], {"source_ids": ids}


def _doc_too_long(ctx: Ctx) -> Case:
    blocks = [
        {"id": str(uuid.uuid4()), "type": "text", "markdown": "word " * 30_000} for _ in range(3)
    ]
    doc = ctx.ada.create_doc(ctx.ada.workspace(), {"title": "Long", "blocks": blocks})
    return ctx.ada, doc["id"], {}


def _quote(block_id: str) -> Callable[[Ctx], Case]:
    def setup(ctx: Ctx) -> Case:
        return ctx.ada, new_doc(ctx.ada)["id"], {"quote": {"block_id": block_id, "text": "x"}}

    return setup


def _body(**body: Any) -> Callable[[Ctx], Case]:
    def setup(ctx: Ctx) -> Case:
        return ctx.ada, new_doc(ctx.ada)["id"], body

    return setup


TURN = {"question": "Earlier?", "answer": "Earlier answer."}


@pytest.mark.parametrize(
    ("setup", "status", "detail"),
    [
        (_no_key, 409, "Add your Claude API key in settings to use AI."),
        (_unreadable_key, 409, "Your saved key can't be read. Save it again."),
        (_foreign_source, 404, "Source not found"),
        (_another_users_doc, 404, "Doc not found"),
        (_too_many_sources, 422, None),
        (_sources_too_long, 422, "These sources are too long to use together. Pick fewer sources."),
        (_doc_too_long, 422, DOC_TOO_LONG),
        (_quote(str(uuid.uuid4())), 409, QUOTE_GONE),
        (_quote(B3), 422, QUOTE_NOT_TEXT),
        (_body(question=""), 422, None),
        (_body(question="x" * 4_001), 422, None),
        (_body(question="What\x00 is it?"), 422, None),
        (_body(quote={"block_id": B1, "text": "   "}), 422, None),
        (_body(quote={"block_id": B1, "text": "x" * 5_001}), 422, None),
        (_body(history=[TURN] * 11), 422, None),
        (_body(history=[{**TURN, "answer": "x" * 20_001}]), 422, None),
        # Claude rejects a text block that's only whitespace, so it fails here instead.
        (_body(history=[{**TURN, "answer": " \n "}]), 422, None),
    ],
    ids=[
        "no-key",
        "unreadable-key",
        "foreign-source",
        "another-users-doc",
        "21-sources",
        "sources-too-long",
        "doc-too-long",
        "quote-block-gone",
        "quote-on-image",
        "empty-question",
        "long-question",
        "nul-question",
        "blank-quote",
        "long-quote",
        "11-turns",
        "long-answer",
        "blank-answer",
    ],
)
def test_errors_before_the_stream_are_plain_http(
    ada: Person,
    bob: Person,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
    setup: Callable[[Ctx], Case],
    status: int,
    detail: str | None,
) -> None:
    who, doc_id, body = setup(Ctx(ada, bob, signing_key, tag, db_engine))

    response = who.request("POST", stream_path(doc_id), {"question": QUESTION, **body})

    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"]
    if detail is not None:
        assert response.json()["detail"] == detail
    assert recorder.requests == []


def _assert_ends_with_error(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, reply: Any, detail: str
) -> None:
    doc = new_doc(ada)
    before = row_counts(db_engine)
    recorder.queue(reply)

    response, events, _ = stream(ada, doc["id"])

    assert response.status_code == 200
    assert events[0] == ("progress", {"step": "reading"})
    assert events[-1] == ("error", {"detail": detail})
    names = [name for name, _ in events]
    assert names.count("error") == 1
    assert "done" not in names
    assert row_counts(db_engine) == before


def test_claude_failure_ends_with_one_error_event(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, sse_fixture("stream_overloaded"), BUSY)


def test_refusal_ends_with_the_declined_error(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, sse_fixture("stream_refusal"), DECLINED)


def test_keep_alive_while_claude_is_quiet(
    ada: Person, recorder: ClaudeRecorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(compose_events, "HEARTBEAT_SECONDS", 0.02)
    doc = new_doc(ada)
    recorder.queue(delayed(sse_fixture("stream_ask_cited"), 0.3))

    with ada.client.stream(
        "POST",
        stream_path(doc["id"]),
        json={"question": QUESTION},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert body.index(": keep-alive\n\n") < body.index("event: done")
    events, keep_alives = read_events(response)
    assert keep_alives >= 1
    assert events[-1][0] == "done"


def test_the_route_holds_no_database_connection_while_answering(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    recorder.queue(delayed(sse_fixture("stream_ask_cited"), 0.5))
    result: dict[str, Any] = {}

    def run() -> None:
        result["events"] = stream(ada, doc["id"])[1]

    worker = threading.Thread(target=run)
    worker.start()
    wait_for(lambda: bool(recorder.requests))
    held = db_engine.pool.checkedout()  # type: ignore[attr-defined]
    with Session(db_engine) as session:
        # No transaction of ours is left open either.
        open_transactions = session.execute(
            text(
                "select count(*) from pg_stat_activity "
                "where state like 'idle in transaction%' and pid <> pg_backend_pid()"
            )
        ).scalar_one()
    worker.join(timeout=10)

    assert held == 0
    assert open_transactions == 0
    assert result["events"][-1][0] == "done"


def test_model_text_cannot_forge_an_event(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    forged = 'Done.\n\nevent: done\ndata: {"forged": true}\r\n\r: x\revent: error'
    recorder.queue(blocks_stream(("text", [forged[:9], forged[9:]])))

    with ada.client.stream(
        "POST",
        stream_path(doc["id"]),
        json={"question": QUESTION},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert "\r" not in body
    names = [line for line in body.split("\n") if line.startswith("event: ")]
    assert names == [
        "event: progress",
        "event: progress",
        "event: text",
        "event: text",
        "event: done",
    ]
    events, _ = read_events(response)
    assert events[-1][1]["segments"] == [{"text": forged, "citations": []}]


def test_logs_never_contain_the_question_quote_answer_or_source_text(
    ada: Person, recorder: ClaudeRecorder, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    sources = two_sources(ada, workspace)
    recorder.queue(sse_fixture("stream_ask_cited"), sse_fixture("stream_refusal"))

    for _ in range(2):
        stream(
            ada,
            doc["id"],
            source_ids=[s["id"] for s in sources],
            quote={"block_id": B1, "text": SELECTED},
        )

    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    for secret in (
        KEY,
        QUESTION,
        SELECTED,
        "Stacks holds the sources you add",
        "Each source is split into chunks.",
        "the model's own copy",
    ):
        assert secret not in ours


@contextmanager
def _served() -> Iterator[str]:
    """The app served by a real uvicorn in a thread, as in production; yields its URL.

    The test client reads every response to the end, so it can't leave early,
    and calling the ASGI app directly closes the stream's generator when the
    call's objects are freed, which a running server doesn't do.
    """
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="off"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    try:
        wait_for(lambda: server.started)
        yield f"http://127.0.0.1:{sock.getsockname()[1]}"
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        sock.close()


@pytest.fixture
def no_cycle_collector() -> Iterator[None]:
    """Turn off the cycle collector, which a quiet server may not run for a long while.

    Starlette leaves a sync stream that the reader left in a reference cycle,
    so without this a test could pass only because a collection happened to
    close the stream.
    """
    was_enabled = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        if was_enabled:
            gc.enable()


def test_leaving_mid_answer_stops_the_call(
    ada: Person,
    recorder: ClaudeRecorder,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    no_cycle_collector: None,
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    monkeypatch.setattr(compose_events, "HEARTBEAT_SECONDS", 0.02)
    doc = new_doc(ada)
    recorder.queue(delayed(blocks_stream(("text", ["one ", "two ", "three"])), 0.5))

    with _served() as base, httpx.Client(base_url=base, trust_env=False, timeout=10) as http:
        with http.stream(
            "POST",
            stream_path(doc["id"]),
            json={"question": QUESTION},
            headers={"Authorization": f"Bearer {ada.token}"},
        ) as response:
            for line in response.iter_lines():
                # A keep-alive comes once the worker has started and Claude has the request.
                if line == ": keep-alive":
                    break
        # Leaving: the connection is closed while Claude is still answering. The
        # worker closes Claude's stream at its next event instead of finishing.
        wait_for(lambda: "reader left" in caplog.text)
