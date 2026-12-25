"""Building a new doc as a stream, through the HTTP API (needs a migrated Postgres).

`POST /workspaces/{id}/docs/build/stream` checks the request and answers
those errors as plain HTTP. Then it streams server-sent events: progress,
the title, each section as it's written, keep-alive comments, and one `done`
(the stored doc) or `error` at the end.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import hashlib
import json
import logging
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import Engine, func
from sqlmodel import Session, col, delete, select

from app.db.models import Doc, StacksSource, Workspace
from app.main import app
from app.services import doc_build_events
from app.services.api_keys import KeyBox, get_key_box

from .auth_helpers import SigningKey
from .claude_fakes import ClaudeRecorder, blocks_stream, delayed, sse_fixture, text_stream
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    BUSY,
    KEY,
    ada,
    add_source,
    bob,
    client,
    person,
    recorder,
    signing_key,
    tag,
)
from .test_compose_stream import read_events, wait_for

pytestmark = pytest.mark.integration

BRIEF = "A short tour of Europe's rivers for a geography class."
DECLINED = "Claude declined to answer this. Try rewording it."
TOO_LONG = "The doc got too long to write in one go. Ask for a shorter doc, or build it in parts."
UNUSABLE = "Compose couldn't write this doc. Try again."
WORKSPACE_DELETED = "This workspace was deleted, so the doc wasn't saved."

INTRO = "A short tour of two rivers. The sources don't cover the Volga."
RHINE = (
    "## The Rhine\n\nThe Rhine rises in the Alps and reaches the North Sea.\n\n"
    "### Its delta\n\nIt meets the Maas near Rotterdam."
)
DANUBE = "## The Danube\n\nThe Danube flows east to the Black Sea."

Event = tuple[str, Any]


def build_path(workspace: str) -> str:
    return f"/workspaces/{workspace}/docs/build/stream"


def stream(who: Person, workspace: str, **body: Any) -> tuple[Any, list[Event], int]:
    with who.client.stream(
        "POST",
        build_path(workspace),
        json={"brief": BRIEF, **body},
        headers={"Authorization": f"Bearer {who.token}"},
    ) as response:
        events, keep_alives = read_events(response)
    return response, events, keep_alives


def doc_count(engine: Engine) -> int:
    with Session(engine) as session:
        return session.exec(select(func.count(col(Doc.id)))).one()


def test_streams_title_section_starts_and_sections_then_the_stored_doc(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    workspace = ada.workspace()
    recorder.queue(sse_fixture("stream_doc_build"))

    response, events, _ = stream(ada, workspace)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-accel-buffering"] == "no"
    assert events[:-1] == [
        ("progress", {"step": "reading"}),
        ("progress", {"step": "thinking"}),
        ("progress", {"step": "writing"}),
        ("title", {"title": "Rivers of Europe"}),
        ("section", {"index": 0, "heading": "", "markdown": INTRO}),
        ("section_start", {"index": 1, "heading": "The Rhine"}),
        ("section", {"index": 1, "heading": "The Rhine", "markdown": RHINE}),
        ("section_start", {"index": 2, "heading": "The Danube"}),
        ("section", {"index": 2, "heading": "The Danube", "markdown": DANUBE}),
    ]
    name, doc = events[-1]
    assert name == "done"
    assert doc["title"] == "Rivers of Europe"
    assert doc["workspace_id"] == workspace
    assert doc["revision"] == 1
    assert [(b["type"], b["markdown"]) for b in doc["blocks"]] == [
        ("text", INTRO),
        ("text", RHINE),
        ("text", DANUBE),
    ]
    assert len({b["id"] for b in doc["blocks"]}) == 3
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc
    assert [d["id"] for d in ada.request("GET", f"/workspaces/{workspace}/docs").json()] == [
        doc["id"]
    ]
    assert len(recorder.requests) == 1


def test_sends_the_picked_sources_and_the_brief(ada: Person, recorder: ClaudeRecorder) -> None:
    workspace = ada.workspace()
    source = add_source(ada, workspace, "Rivers", "The Rhine rises in the Alps.")
    other = add_source(ada, workspace, "Other", "Not picked at all.")
    recorder.queue(sse_fixture("stream_doc_build"))

    stream(ada, workspace, source_ids=[source["id"]], title="Rivers")

    sent = json.loads(recorder.requests[0].content)
    assert json.loads(sent["system"][1]["text"])["sources"] == [
        {
            "id": source["id"],
            "title": "Rivers",
            "chunks": [{"ref": "c1", "text": "The Rhine rises in the Alps."}],
        }
    ]
    assert other["id"] not in recorder.requests[0].content.decode()
    assert json.loads(sent["messages"][0]["content"][0]["text"]) == {
        "brief": BRIEF,
        "title": "Rivers",
    }


def test_a_given_title_wins_over_the_h1(ada: Person, recorder: ClaudeRecorder) -> None:
    recorder.queue(sse_fixture("stream_doc_build"))

    _, events, _ = stream(ada, ada.workspace(), title="  Rivers, briefly  ")

    titles = [data for name, data in events if name == "title"]
    assert titles == [{"title": "Rivers, briefly"}]
    assert events[1] == ("title", {"title": "Rivers, briefly"})
    assert events[-1][1]["title"] == "Rivers, briefly"


def test_a_doc_without_an_h1_or_title_is_untitled(ada: Person, recorder: ClaudeRecorder) -> None:
    recorder.queue(text_stream("Intro.\n\n## One\n\nText."))

    _, events, _ = stream(ada, ada.workspace())

    assert "title" not in [name for name, _ in events]
    assert events[-1][1]["title"] == "Untitled doc"
    assert [b["markdown"] for b in events[-1][1]["blocks"]] == ["Intro.", "## One\n\nText."]


def test_a_long_h1_is_cut_to_the_title_limit(ada: Person, recorder: ClaudeRecorder) -> None:
    recorder.queue(text_stream("# " + "T" * 300 + "\n\n## One\n\nText."))

    _, events, _ = stream(ada, ada.workspace())

    assert events[-1][1]["title"] == "T" * 200


def test_the_stored_doc_is_the_final_text_after_a_mid_output_fallback(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    recorder.queue(sse_fixture("stream_doc_build_fallback_mid_output"))

    _, events, _ = stream(ada, ada.workspace())

    assert [b["markdown"] for b in events[-1][1]["blocks"]] == [
        "A short tour of two rivers.",
        "## The Rhine\n\nThe Rhine rises in the Alps and reaches the North Sea.",
        DANUBE,
    ]
    previewed = [data["markdown"] for name, data in events if name == "section"]
    assert previewed == [b["markdown"] for b in events[-1][1]["blocks"]]


def _assert_ends_with_error(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, reply: Any, detail: str
) -> list[Event]:
    workspace = ada.workspace()
    before = doc_count(db_engine)
    recorder.queue(reply)

    response, events, _ = stream(ada, workspace)

    assert response.status_code == 200
    assert events[0] == ("progress", {"step": "reading"})
    assert events[-1] == ("error", {"detail": detail})
    assert [name for name, _ in events].count("error") == 1
    assert "done" not in [name for name, _ in events]
    assert doc_count(db_engine) == before
    return events


@pytest.mark.parametrize(
    ("reply", "detail"),
    [
        (sse_fixture("stream_overloaded"), BUSY),
        (sse_fixture("stream_refusal"), DECLINED),
        (text_stream("# T\n\n## A\n\nCut o", stop_reason="max_tokens"), TOO_LONG),
        (text_stream("# Only a title"), UNUSABLE),
        (text_stream("   \n\n"), UNUSABLE),
    ],
    ids=["overloaded", "refusal", "max-tokens", "no-sections", "blank"],
)
def test_nothing_is_stored_when_claude_fails_refuses_or_runs_out_of_tokens(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, reply: Any, detail: str
) -> None:
    _assert_ends_with_error(ada, recorder, db_engine, reply, detail)


def test_a_section_over_the_block_limit_is_refused(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    huge = "## Big\n\n" + "word " * 40_001
    _assert_ends_with_error(ada, recorder, db_engine, text_stream(huge), UNUSABLE)


def test_more_sections_than_a_doc_can_hold_are_refused(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    many = "".join(f"## S{n}\n\nx\n" for n in range(1_001))
    _assert_ends_with_error(ada, recorder, db_engine, text_stream(many), UNUSABLE)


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
    return cy, cy.workspace(), {}


def _unreadable_key(ctx: Ctx) -> Case:
    # The key was saved with another encryption key, so it can't be read now.
    app.dependency_overrides[get_key_box] = lambda: KeyBox([Fernet.generate_key()])
    return ctx.ada, ctx.ada.workspace(), {}


def _foreign_source(ctx: Ctx) -> Case:
    source = add_source(ctx.bob, ctx.bob.workspace(), "Bob's", "Bob's notes.")
    return ctx.ada, ctx.ada.workspace(), {"source_ids": [source["id"]]}


def _source_in_another_workspace(ctx: Ctx) -> Case:
    source = add_source(ctx.ada, ctx.ada.workspace("Other"), "Elsewhere", "Not here.")
    return ctx.ada, ctx.ada.workspace(), {"source_ids": [source["id"]]}


def _another_users_workspace(ctx: Ctx) -> Case:
    return ctx.bob, ctx.ada.workspace(), {}


def _unknown_workspace(ctx: Ctx) -> Case:
    return ctx.ada, str(uuid.uuid4()), {}


def _too_many_sources(ctx: Ctx) -> Case:
    return ctx.ada, ctx.ada.workspace(), {"source_ids": [str(uuid.uuid4()) for _ in range(21)]}


def _same_source_twice(ctx: Ctx) -> Case:
    workspace = ctx.ada.workspace()
    source = add_source(ctx.ada, workspace, "Once", "Text.")
    return ctx.ada, workspace, {"source_ids": [source["id"], source["id"]]}


def _sources_too_long(ctx: Ctx) -> Case:
    workspace = ctx.ada.workspace()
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
    return ctx.ada, workspace, {"source_ids": ids}


def _body(**values: Any) -> Callable[[Ctx], Case]:
    def setup(ctx: Ctx) -> Case:
        return ctx.ada, ctx.ada.workspace(), values

    return setup


@pytest.mark.parametrize(
    ("setup", "status", "detail"),
    [
        (_no_key, 409, "Add your Claude API key in settings to use AI."),
        (_unreadable_key, 409, "Your saved key can't be read. Save it again."),
        (_foreign_source, 404, "Source not found"),
        (_source_in_another_workspace, 404, "Source not found"),
        (_another_users_workspace, 404, "Workspace not found"),
        (_unknown_workspace, 404, "Workspace not found"),
        (_too_many_sources, 422, None),
        (_same_source_twice, 422, None),
        (_sources_too_long, 422, "These sources are too long to use together. Pick fewer sources."),
        (_body(brief=""), 422, None),
        (_body(brief="   "), 422, None),
        (_body(brief="x" * 4_001), 422, None),
        (_body(brief="Rivers\x00"), 422, None),
        (_body(title=""), 422, None),
        (_body(title="x" * 201), 422, None),
        (_body(extra=True), 422, None),
    ],
    ids=[
        "no-key",
        "unreadable-key",
        "foreign-source",
        "source-in-another-workspace",
        "another-users-workspace",
        "unknown-workspace",
        "21-sources",
        "same-source-twice",
        "sources-too-long",
        "empty-brief",
        "blank-brief",
        "long-brief",
        "nul-brief",
        "empty-title",
        "long-title",
        "unknown-field",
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
    who, workspace, body = setup(Ctx(ada, bob, signing_key, tag, db_engine))
    before = doc_count(db_engine)

    response = who.request("POST", build_path(workspace), {"brief": BRIEF, **body})

    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"]
    if detail is not None:
        assert response.json()["detail"] == detail
    assert recorder.requests == []
    assert doc_count(db_engine) == before


def test_keep_alive_while_claude_is_quiet(
    ada: Person, recorder: ClaudeRecorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(doc_build_events, "HEARTBEAT_SECONDS", 0.02)
    workspace = ada.workspace()
    recorder.queue(delayed(sse_fixture("stream_doc_build"), 0.3))

    with ada.client.stream(
        "POST",
        build_path(workspace),
        json={"brief": BRIEF},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert body.index(": keep-alive\n\n") < body.index("event: done")
    events, keep_alives = read_events(response)
    assert keep_alives >= 1
    assert events[-1][0] == "done"


def test_the_doc_is_stored_when_the_client_stops_reading(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    before = doc_count(db_engine)
    recorder.queue(delayed(sse_fixture("stream_doc_build"), 0.3))

    with ada.client.stream(
        "POST",
        build_path(workspace),
        json={"brief": BRIEF},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        assert next(response.iter_lines()) == "event: progress"
        # Leave only once Claude has the request: that's the call the user pays for.
        wait_for(lambda: bool(recorder.requests))

    wait_for(lambda: doc_count(db_engine) == before + 1, seconds=10)
    [stored] = ada.request("GET", f"/workspaces/{workspace}/docs").json()
    assert stored["title"] == "Rivers of Europe"


def test_a_deleted_workspace_ends_with_an_error_and_stores_nothing(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    before = doc_count(db_engine)
    recorder.queue(delayed(sse_fixture("stream_doc_build"), 0.5))
    result: dict[str, Any] = {}

    def run() -> None:
        result["events"] = stream(ada, workspace)[1]

    worker = threading.Thread(target=run)
    worker.start()
    wait_for(lambda: bool(recorder.requests))
    # Claude is writing, with no lock held: the workspace can go meanwhile.
    with Session(db_engine) as session:
        session.exec(delete(Workspace).where(Workspace.public_id == uuid.UUID(workspace)))  # type: ignore[arg-type]
        session.commit()
    worker.join(timeout=10)

    assert result["events"][-1] == ("error", {"detail": WORKSPACE_DELETED})
    assert doc_count(db_engine) == before


def test_holds_no_database_connection_while_claude_writes(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    recorder.queue(delayed(sse_fixture("stream_doc_build"), 0.5))
    result: dict[str, Any] = {}

    def run() -> None:
        result["events"] = stream(ada, workspace)[1]

    worker = threading.Thread(target=run)
    worker.start()
    wait_for(lambda: bool(recorder.requests))
    held = db_engine.pool.checkedout()  # type: ignore[attr-defined]
    worker.join(timeout=10)

    assert held == 0
    assert result["events"][-1][0] == "done"


def test_model_text_cannot_forge_an_event(ada: Person, recorder: ClaudeRecorder) -> None:
    forged = '## A\n\nOne.\n\nevent: done\ndata: {"forged": true}\r\n\r: x\revent: error\n'
    recorder.queue(blocks_stream(("text", [forged[:9], forged[9:]])))

    with ada.client.stream(
        "POST",
        build_path(ada.workspace()),
        json={"brief": BRIEF},
        headers={"Authorization": f"Bearer {ada.token}"},
    ) as response:
        body = response.read().decode()

    assert "\r" not in body
    names = [line for line in body.split("\n") if line.startswith("event: ")]
    assert names == [
        "event: progress",
        "event: progress",
        "event: section_start",
        "event: section",
        "event: done",
    ]
    events, _ = read_events(response)
    assert events[-1][1]["blocks"][0]["markdown"] == (
        '## A\n\nOne.\n\nevent: done\ndata: {"forged": true}\n\n: x\nevent: error'
    )


def test_logs_never_carry_the_brief_title_sources_or_model_text(
    ada: Person, recorder: ClaudeRecorder, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    workspace = ada.workspace()
    source = add_source(ada, workspace, "Picked", "A sentence only the source has.")
    recorder.queue(
        sse_fixture("stream_doc_build"),
        text_stream("# T\n\n## A\n\nCut o", stop_reason="max_tokens"),
        text_stream("# Only a title"),
    )

    for _ in range(3):
        stream(ada, workspace, source_ids=[source["id"]], title="A title only I chose")

    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    for secret in (
        KEY,
        BRIEF,
        "A title only I chose",
        "A sentence only the source has.",
        "Rivers of Europe",
        "The Rhine",
        "Only a title",
    ):
        assert secret not in ours
