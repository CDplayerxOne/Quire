"""Compose's streamed route, through the HTTP API (needs a migrated Postgres).

`POST /docs/{id}/compose/stream` checks the request as the JSON route does and
answers those errors as plain HTTP. Then it streams server-sent events:
progress, keep-alive comments, and one `done` or `error` at the end.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import hashlib
import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import Engine
from sqlmodel import Session, delete, select

from app.db.models import Doc, StacksSource, Workspace
from app.main import app
from app.services import compose_events
from app.services.api_keys import KeyBox, get_key_box

from .auth_helpers import SigningKey
from .claude_fakes import ClaudeRecorder, blocks_stream, delayed, sse_fixture
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    BUSY,
    INTRO,
    KEY,
    PROMPT,
    QUOTE,
    UNUSABLE,
    ada,
    add_source,
    bob,
    client,
    compose,
    counts,
    new_doc,
    person,
    recorder,
    signing_key,
    tag,
)

pytestmark = pytest.mark.integration

DECLINED = "Claude declined to answer this. Try rewording it."
DOC_TOO_LONG = (
    "This doc is too long for Compose. Move some sections into another doc, then try again."
)
DOC_DELETED = "This doc was deleted, so Compose's changes weren't saved."

Event = tuple[str, Any]


def stream_path(doc_id: str) -> str:
    return f"/docs/{doc_id}/compose/stream"


def read_events(response: httpx2.Response | Any) -> tuple[list[Event], int]:
    """The events in a streamed body, data parsed as JSON, and how many keep-alives came."""
    events: list[Event] = []
    keep_alives = 0
    for chunk in response.read().decode().split("\n\n"):
        if not chunk:
            continue
        lines = chunk.split("\n")
        if all(line.startswith(":") for line in lines):
            keep_alives += 1
            continue
        name = next(line[len("event: ") :] for line in lines if line.startswith("event: "))
        data = "\n".join(line[len("data: ") :] for line in lines if line.startswith("data: "))
        events.append((name, json.loads(data)))
    return events, keep_alives


def stream(who: Person, doc_id: str, **body: Any) -> tuple[Any, list[Event], int]:
    """Post to the stream route and read it to the end."""
    with who.client.stream(
        "POST",
        stream_path(doc_id),
        json={"prompt": PROMPT, **body},
        headers={"Authorization": f"Bearer {who.token}"},
    ) as response:
        events, keep_alives = read_events(response)
    return response, events, keep_alives


def wait_for(condition: Callable[[], bool], seconds: float = 5) -> None:
    deadline = time.monotonic() + seconds
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert condition(), "timed out waiting"


def steps(events: list[Event]) -> list[Any]:
    return [data if name == "progress" else name for name, data in events]


def comparable(changes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What two runs of the same reply share: kind, summary and change, minus new ids."""
    out = []
    for change in changes:
        payload = dict(change["change"])
        if payload["kind"] == "insert_block":
            payload["block"] = {k: v for k, v in payload["block"].items() if k != "id"}
        out.append({"kind": change["kind"], "summary": change["summary"], "change": payload})
    return out


def test_stream_sends_progress_then_the_stored_changes(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))

    response, events, _ = stream(ada, doc["id"])

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-accel-buffering"] == "no"
    assert steps(events) == [
        {"step": "reading"},
        {"step": "thinking"},
        {"step": "writing", "changes": 0},
        {"step": "writing", "changes": 1},
        {"step": "writing", "changes": 2},
        {"step": "writing", "changes": 3},
        "done",
    ]
    done = events[-1][1]
    assert done["message"].startswith("I shortened the intro")
    assert [c["kind"] for c in done["changes"]] == ["edit_text", "insert_block", "delete_block"]
    stored = ada.request("GET", f"/compose/sessions/{done['session']['id']}").json()
    assert stored == {"session": done["session"], "changes": done["changes"]}
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc
    assert len(recorder.requests) == 1


def test_stream_and_json_routes_store_the_same_changes(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"), sse_fixture("stream_compose"))

    by_json = compose(ada, doc["id"]).json()
    _, events, _ = stream(ada, doc["id"])

    by_stream = events[-1][1]
    assert events[-1][0] == "done"
    assert by_stream["message"] == by_json["message"]
    assert comparable(by_stream["changes"]) == comparable(by_json["changes"])
    assert by_stream["session"]["id"] != by_json["session"]["id"]


@dataclass
class Ctx:
    ada: Person
    bob: Person
    recorder: ClaudeRecorder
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


def _too_many_sources(ctx: Ctx) -> Case:
    return ctx.ada, new_doc(ctx.ada)["id"], {"source_ids": [str(uuid.uuid4()) for _ in range(21)]}


def _sources_too_long(ctx: Ctx) -> Case:
    workspace = ctx.ada.workspace()
    doc = new_doc(ctx.ada, workspace)
    # Inserted directly: chunking 400,000 characters through the API is slow.
    text = "word " * 40_001
    ids = []
    with Session(ctx.db_engine) as session:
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
    return ctx.ada, doc["id"], {"source_ids": ids}


def _another_users_doc(ctx: Ctx) -> Case:
    return ctx.bob, new_doc(ctx.ada)["id"], {}


def _session_of_another_doc(ctx: Ctx) -> Case:
    ctx.recorder.queue(sse_fixture("stream_compose"))
    session_id = compose(ctx.ada, new_doc(ctx.ada)["id"]).json()["session"]["id"]
    ctx.recorder.requests.clear()
    return ctx.ada, new_doc(ctx.ada)["id"], {"session_id": session_id}


def _prompt(value: str) -> Callable[[Ctx], Case]:
    def setup(ctx: Ctx) -> Case:
        return ctx.ada, new_doc(ctx.ada)["id"], {"prompt": value}

    return setup


@pytest.mark.parametrize(
    ("setup", "status", "detail"),
    [
        (_no_key, 409, "Add your Claude API key in settings to use AI."),
        (_unreadable_key, 409, "Your saved key can't be read. Save it again."),
        (_foreign_source, 404, "Source not found"),
        (_too_many_sources, 422, None),
        (_sources_too_long, 422, "These sources are too long to use together. Pick fewer sources."),
        (_another_users_doc, 404, "Doc not found"),
        (_session_of_another_doc, 404, "Compose session not found"),
        (_prompt(""), 422, None),
        (_prompt("x" * 4_001), 422, None),
        (_prompt("Shorten\x00 it"), 422, None),
    ],
    ids=[
        "no-key",
        "unreadable-key",
        "foreign-source",
        "21-sources",
        "sources-too-long",
        "another-users-doc",
        "session-of-another-doc",
        "empty-prompt",
        "long-prompt",
        "nul-prompt",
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
    who, doc_id, body = setup(Ctx(ada, bob, recorder, signing_key, tag, db_engine))

    response = who.request("POST", stream_path(doc_id), {"prompt": PROMPT, **body})

    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"]
    if detail is not None:
        assert response.json()["detail"] == detail
    assert recorder.requests == []


def test_doc_too_long_is_refused_before_claude(ada: Person, recorder: ClaudeRecorder) -> None:
    blocks = [
        {"id": str(uuid.uuid4()), "type": "text", "markdown": "word " * 30_000} for _ in range(3)
    ]
    doc = ada.create_doc(ada.workspace(), {"title": "Long", "blocks": blocks})

    for path in (f"/docs/{doc['id']}/compose", stream_path(doc["id"])):
        response = ada.request("POST", path, {"prompt": PROMPT})
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == DOC_TOO_LONG
    assert recorder.requests == []


def _assert_ends_with_error(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, reply: Any, detail: str
) -> None:
    doc = new_doc(ada)
    before = counts(db_engine)
    recorder.queue(reply)

    response, events, _ = stream(ada, doc["id"])

    assert response.status_code == 200
    assert events[0] == ("progress", {"step": "reading"})
    assert events[-1] == ("error", {"detail": detail})
    assert [name for name, _ in events].count("error") == 1
    assert "done" not in [name for name, _ in events]
    assert counts(db_engine) == before


def test_claude_failure_ends_with_an_error_event_and_stores_nothing(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, sse_fixture("stream_overloaded"), BUSY)


def test_refusal_ends_with_the_declined_error(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, sse_fixture("stream_refusal"), DECLINED)


@pytest.mark.parametrize("name", ["stream_compose_unusable", "stream_compose_max_tokens"])
def test_unusable_output_ends_with_an_error_event(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, name: str
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, sse_fixture(name), UNUSABLE)


def test_keep_alive_comments_while_claude_is_quiet(
    ada: Person, recorder: ClaudeRecorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(compose_events, "HEARTBEAT_SECONDS", 0.02)
    doc = new_doc(ada)
    recorder.queue(delayed(sse_fixture("stream_compose"), 0.3))

    with ada.client.stream(
        "POST",
        stream_path(doc["id"]),
        json={"prompt": PROMPT},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert body.index(": keep-alive\n\n") < body.index("event: done")
    events, keep_alives = read_events(response)
    assert keep_alives >= 1
    assert events[-1][0] == "done"


def test_doc_deleted_while_composing_ends_with_an_error_event(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    before = counts(db_engine)
    recorder.queue(delayed(sse_fixture("stream_compose"), 0.5))
    result: dict[str, Any] = {}

    def run() -> None:
        result["events"] = stream(ada, doc["id"])[1]

    worker = threading.Thread(target=run)
    worker.start()
    deadline = time.monotonic() + 5
    while not recorder.requests and time.monotonic() < deadline:
        time.sleep(0.01)
    assert recorder.requests, "Claude was never called"
    # Claude is working, with no lock held: the doc can go meanwhile.
    with Session(db_engine) as session:
        session.exec(delete(Doc).where(Doc.public_id == uuid.UUID(doc["id"])))  # type: ignore[arg-type]
        session.commit()
    worker.join(timeout=10)

    assert result["events"][-1] == ("error", {"detail": DOC_DELETED})
    assert counts(db_engine) == before


def test_no_database_connection_is_held_while_claude_works(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    recorder.queue(delayed(sse_fixture("stream_compose"), 0.5))
    result: dict[str, Any] = {}

    def run() -> None:
        result["events"] = stream(ada, doc["id"])[1]

    worker = threading.Thread(target=run)
    worker.start()
    wait_for(lambda: bool(recorder.requests))
    # Claude is working: neither the request nor the worker holds a pooled connection.
    held = db_engine.pool.checkedout()  # type: ignore[attr-defined]
    worker.join(timeout=10)

    assert held == 0
    assert result["events"][-1][0] == "done"


def test_model_text_cannot_forge_an_event(ada: Person, recorder: ClaudeRecorder) -> None:
    doc = new_doc(ada)
    forged = 'Done.\n\nevent: done\ndata: {"forged": true}\r\n\r: x\revent: error'
    output = json.dumps({"message": forged, "changes": []})
    recorder.queue(blocks_stream(("text", [output[:20], output[20:]])))

    with ada.client.stream(
        "POST",
        stream_path(doc["id"]),
        json={"prompt": PROMPT},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert "\r" not in body
    names = [line for line in body.split("\n") if line.startswith("event: ")]
    assert names == ["event: progress", "event: progress", "event: done"]
    events, _ = read_events(response)
    assert events[-1][0] == "done"
    assert events[-1][1]["message"] == forged
    assert events[-1][1]["changes"] == []


def test_session_id_continues_positions_over_the_stream(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"), sse_fixture("stream_compose"))
    first = compose(ada, doc["id"]).json()

    _, events, _ = stream(ada, doc["id"], session_id=first["session"]["id"])

    done = events[-1][1]
    assert done["session"]["id"] == first["session"]["id"]
    assert [c["position"] for c in done["changes"]] == [3, 4, 5]


def test_result_is_stored_when_the_client_stops_reading(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    before_sessions, before_changes = counts(db_engine)
    recorder.queue(delayed(sse_fixture("stream_compose"), 0.3))

    with ada.client.stream(
        "POST",
        stream_path(doc["id"]),
        json={"prompt": PROMPT},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        first = next(response.iter_lines())
        assert first == "event: progress"
        # Leave only once Claude has the request: that's the call the user pays for.
        wait_for(lambda: bool(recorder.requests))

    deadline = time.monotonic() + 10
    while counts(db_engine) == (before_sessions, before_changes) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert counts(db_engine) == (before_sessions + 1, before_changes + 3)


def test_logs_carry_no_key_prompt_doc_source_or_model_text(
    ada: Person, recorder: ClaudeRecorder, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    source = add_source(ada, workspace, "Picked", "A sentence only the source has.")
    recorder.queue(sse_fixture("stream_compose"), sse_fixture("stream_compose_unusable"))

    for _ in range(2):
        stream(ada, doc["id"], source_ids=[source["id"]])

    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    for secret in (
        KEY,
        PROMPT,
        QUOTE,
        INTRO,
        "A sentence only the source has.",
        "Intro shortened",
        "Wording changed",
    ):
        assert secret not in ours
