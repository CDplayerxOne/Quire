"""Opus 5.6 needs 30-day data retention; a key under zero data retention falls back to Opus 5.5.

Claude answers with a 400 `invalid_request_error` to every Opus 5.6 request from
an organization or workspace without 30-day retention. The client every feature
uses sends that request once more on the model in
`claude_models.RETENTION_FALLBACKS`, and only for that refusal.
"""

import json
import logging
from typing import Any

import anthropic
import httpx2
import pytest

from app import claude_models
from app.services.claude import (
    ClaudeError,
    compose_changes,
    make_client,
    stream_reply,
    write_title,
)

from .claude_fakes import ClaudeRecorder, fixture, sse_fixture, text_stream

USER_KEY = "sk-ant-api03-retention-key-not-real-0123456789AbCd"
PROMPT = "What is Quire for?"
FAILED = "Claude couldn't answer this request. Try again."
OPUS_5_5 = "claude-opus-5-5"


def body(request: httpx2.Request) -> dict[str, Any]:
    return json.loads(request.content)


def reply(recorder: ClaudeRecorder) -> list[str]:
    return list(stream_reply(recorder.client(USER_KEY), PROMPT))


def compose_output() -> str:
    return json.dumps({"message": "Done.", "changes": []})


def compose(recorder: ClaudeRecorder) -> Any:
    return compose_changes(
        recorder.client(USER_KEY), sources_json=None, doc_json="{}", prompt=PROMPT
    )


def test_opus_falls_back_to_opus_5_5() -> None:
    assert claude_models.RETENTION_FALLBACKS == {claude_models.OPUS: OPUS_5_5}
    # A fallback is never retried in turn, so it must not need retention itself.
    for fallback in claude_models.RETENTION_FALLBACKS.values():
        assert fallback not in claude_models.RETENTION_FALLBACKS


def test_reply_is_sent_again_on_opus_5_5() -> None:
    recorder = ClaudeRecorder(fixture("error_data_retention"), sse_fixture("stream_reply"))

    assert "".join(reply(recorder)) == (
        "Quire keeps your sources in Stacks.\n\nAsk about them in the margin."
    )

    first, second = recorder.requests
    assert body(first)["model"] == claude_models.OPUS
    assert body(second)["model"] == OPUS_5_5
    # Everything but the model is the same request: prompt, settings, fallbacks.
    assert {**body(first), "model": OPUS_5_5} == body(second)
    assert second.url.path == first.url.path
    assert second.headers["anthropic-beta"] == first.headers["anthropic-beta"]
    assert second.headers["authorization"] == f"Bearer {USER_KEY}"


def test_compose_records_opus_5_5_as_the_model_that_answered() -> None:
    recorder = ClaudeRecorder(
        fixture("error_data_retention"), text_stream(compose_output(), model=OPUS_5_5)
    )

    result = compose(recorder)

    assert result.output == {"message": "Done.", "changes": []}
    assert result.model == OPUS_5_5
    assert [body(request)["model"] for request in recorder.requests] == [
        claude_models.COMPOSE.model,
        OPUS_5_5,
    ]


def test_a_server_side_fallback_after_opus_5_5_is_still_named() -> None:
    recorder = ClaudeRecorder(
        fixture("error_data_retention"),
        text_stream(compose_output(), model="claude-opus-4-8", fallback_from=OPUS_5_5),
    )

    assert compose(recorder).model == "claude-opus-4-8"


def test_other_bad_requests_are_not_sent_again() -> None:
    recorder = ClaudeRecorder(fixture("error_invalid_request"))

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.message == FAILED
    assert len(recorder.requests) == 1


def test_if_opus_5_5_refuses_too_the_error_stands() -> None:
    recorder = ClaudeRecorder(fixture("error_data_retention"), fixture("error_data_retention"))

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.message == FAILED
    assert [body(request)["model"] for request in recorder.requests] == [
        claude_models.OPUS,
        OPUS_5_5,
    ]


def test_models_without_a_fallback_are_not_sent_again() -> None:
    # Titles use Haiku, which doesn't need retention; if this refusal ever came
    # back for it, there's nothing to fall back to.
    recorder = ClaudeRecorder(fixture("error_data_retention"))

    with pytest.raises(ClaudeError) as raised:
        write_title(recorder.client(USER_KEY), PROMPT)

    assert raised.value.message == FAILED
    assert len(recorder.requests) == 1


def test_other_requests_are_left_alone() -> None:
    # The same refusal on an endpoint other than messages isn't retried.
    recorder = ClaudeRecorder(fixture("error_data_retention"))
    client = recorder.client(USER_KEY)

    with pytest.raises(anthropic.BadRequestError):
        client.messages.count_tokens(
            model=claude_models.OPUS, messages=[{"role": "user", "content": PROMPT}]
        )

    assert len(recorder.requests) == 1


def test_every_client_has_the_fallback() -> None:
    # Clients copied for one call (a timeout of their own) keep it too.
    recorder = ClaudeRecorder(fixture("error_data_retention"), fixture("message_title"))
    client = make_client(USER_KEY, http_client=recorder.http_client()).with_options(timeout=5.0)

    client.messages.create(
        model=claude_models.OPUS,
        max_tokens=64,
        messages=[{"role": "user", "content": PROMPT}],
    )

    assert [body(request)["model"] for request in recorder.requests] == [
        claude_models.OPUS,
        OPUS_5_5,
    ]
    # The request sent again keeps the client's own timeout.
    assert [request.extensions["timeout"]["read"] for request in recorder.requests] == [5.0, 5.0]


def test_the_retry_is_logged_without_the_key_or_prompt(
    caplog: pytest.LogCaptureFixture,
) -> None:
    recorder = ClaudeRecorder(fixture("error_data_retention"), sse_fixture("stream_reply"))

    with caplog.at_level(logging.INFO):
        reply(recorder)

    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert "req_fixture_error_data_retention" in logged
    assert OPUS_5_5 in logged
    assert USER_KEY not in logged
    assert PROMPT not in logged
