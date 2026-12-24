"""Ask's event relay without the HTTP layer or a database (no network)."""

import json
import logging
import time

import pytest

from app.services import ask_events, compose_events
from app.services.ask import Prepared
from app.services.ask_prompt import question_text

from .claude_fakes import ClaudeRecorder, blocks_stream, delayed, sse_fixture

PREPARED = Prepared(
    sources=(),
    doc_json=json.dumps({"title": "Notes", "blocks": []}),
    history=(),
    question_text=question_text(None, "Why?"),
    api_key="sk-ant-api03-ask-events-not-real-0123",
)


def test_events_end_with_one_done() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))

    framed = list(ask_events.events(recorder.client, PREPARED))

    names = [chunk.split("\n")[0] for chunk in framed]
    assert names[0] == "event: progress"
    assert names[-1] == "event: done"
    assert names.count("event: done") == 1
    assert "event: error" not in names


def test_an_unexpected_failure_ends_with_fixed_copy(caplog: pytest.LogCaptureFixture) -> None:
    def broken(api_key: str) -> object:
        raise RuntimeError("secret detail")

    framed = list(ask_events.events(broken, PREPARED))  # type: ignore[arg-type]

    assert framed[-1] == 'event: error\ndata: {"detail": "Ask couldn\'t finish. Try again."}\n\n'
    assert "secret detail" not in caplog.text
    assert "RuntimeError" in caplog.text


def test_leaving_stops_the_call_quietly(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    monkeypatch.setattr(compose_events, "HEARTBEAT_SECONDS", 0.02)
    recorder = ClaudeRecorder(delayed(blocks_stream(("text", ["one ", "two ", "three"])), 0.2))
    relayed = ask_events.events(recorder.client, PREPARED)

    assert next(relayed).startswith("event: progress")
    # A keep-alive: the worker is running and Claude has the request.
    assert next(relayed) == compose_events.KEEP_ALIVE
    relayed.close()

    deadline = time.monotonic() + 5
    while "reader left" not in caplog.text and time.monotonic() < deadline:
        time.sleep(0.01)
    assert "reader left" in caplog.text
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]
