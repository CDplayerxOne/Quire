"""Chat replies and titles from Claude, replayed from recorded responses (no network)."""

import json
import logging
from typing import Any

import httpx2
import pytest

from app import claude_models
from app.services.claude import ClaudeError, stream_reply, write_title

from .claude_fakes import (
    ClaudeRecorder,
    connection_error,
    fixture,
    not_retried,
    server_error,
    sse_fixture,
)

USER_KEY = "sk-ant-api03-generation-key-not-real-0123456789"
PROMPT = "What is Quire for?"

KEY_REJECTED = "Claude didn't accept your API key. Update it in settings."
NO_PERMISSION = "Your API key can't use this model. Check its permissions in the Claude Console."
RATE_LIMITED = "Your API key hit its rate limit. Wait a minute and try again."
BUSY = "Claude is busy right now. Try again in a moment."
UNREACHABLE = "Couldn't reach Claude. Try again."
DECLINED = "Claude declined to answer this. Try rewording it."
BILLING = (
    "There's a billing problem with your Claude account. Fix it in the Claude Console, "
    "then try again."
)


def body(request: httpx2.Request) -> dict[str, Any]:
    return json.loads(request.content)


def reply(recorder: ClaudeRecorder) -> list[str]:
    return list(stream_reply(recorder.client(USER_KEY), PROMPT))


def test_chat_replies_use_opus_and_titles_use_haiku() -> None:
    assert claude_models.CHAT_REPLY.model == claude_models.OPUS
    assert claude_models.CHAT_REPLY.effort == "medium"
    # Titles are a few words, so the cheaper model saves users money.
    assert claude_models.CHAT_TITLE.model == claude_models.HAIKU
    assert claude_models.CHAT_TITLE.effort == "low"
    assert claude_models.CHAT_TITLE.max_tokens == 2048


def test_reply_streams_text_deltas_in_order() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_reply"))

    assert reply(recorder) == [
        "Quire keeps your sources",
        " in Stacks.\n\nAsk",
        " about them in the margin.",
    ]


def test_reply_request_shape() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_reply"))

    reply(recorder)

    [request] = recorder.requests
    assert request.method == "POST"
    assert request.url.path == "/v1/messages"
    assert request.headers["authorization"] == f"Bearer {USER_KEY}"
    sent = body(request)
    assert sent["model"] == claude_models.CHAT_REPLY.model
    assert sent["max_tokens"] == claude_models.CHAT_REPLY.max_tokens
    assert sent["stream"] is True
    assert sent["output_config"] == {"effort": "medium"}
    assert sent["messages"] == [{"role": "user", "content": PROMPT}]
    # Thinking is always on for this model: sending a thinking setting, a budget
    # or sampling parameters is rejected by the API.
    for name in ("thinking", "budget_tokens", "temperature", "top_p", "top_k"):
        assert name not in sent


def test_reply_opts_into_server_side_fallbacks() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_reply"))

    reply(recorder)

    [request] = recorder.requests
    assert "server-side-fallback-2026-07-01" in request.headers["anthropic-beta"].split(",")
    assert body(request)["fallbacks"] == "default"


def test_reply_that_falls_back_mid_stream_keeps_both_parts() -> None:
    # A mid-stream fallback keeps the declined model's partial text, marks the
    # switch with a `fallback` block, and the fallback model continues from it.
    recorder = ClaudeRecorder(sse_fixture("stream_fallback"))

    assert "".join(reply(recorder)) == "Quire keeps your sources in Stacks."


def test_refused_reply_raises_with_fixed_copy() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_refusal"))

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.message == DECLINED


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (fixture("error_authentication"), KEY_REJECTED),
        (fixture("error_permission"), NO_PERMISSION),
        (fixture("error_billing"), BILLING),
        (not_retried(fixture("error_rate_limit")), RATE_LIMITED),
        (not_retried(fixture("error_overloaded")), BUSY),
        (not_retried(server_error(500)), BUSY),
        (sse_fixture("stream_overloaded"), BUSY),
    ],
    ids=["401", "403", "402", "429", "529", "500", "overloaded-mid-stream"],
)
def test_reply_errors_map_to_fixed_copy(response: httpx2.Response, message: str) -> None:
    recorder = ClaudeRecorder(response)

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.message == message
    assert len(recorder.requests) == 1


def test_unreachable_claude() -> None:
    # The SDK retries connection failures twice before giving up.
    recorder = ClaudeRecorder(connection_error(), connection_error(), connection_error())

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.message == UNREACHABLE


def test_errors_log_no_key_or_prompt(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    for name in ("anthropic", "httpx2", "httpcore2", "app"):
        caplog.set_level(logging.DEBUG, logger=name)
    recorder = ClaudeRecorder(fixture("error_authentication"))

    with pytest.raises(ClaudeError) as raised:
        reply(recorder)

    assert raised.value.__cause__ is None
    assert raised.value.__suppress_context__
    assert USER_KEY not in caplog.text
    assert USER_KEY[8:-4] not in caplog.text
    assert USER_KEY not in str(raised.value)
    assert "req_fixture_error_authentication" in caplog.text
    # Our own logs carry neither the prompt nor the API's error message.
    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    assert ours
    assert PROMPT not in ours
    api_message = json.loads(fixture("error_authentication").content)["error"]["message"]
    assert api_message not in ours


def test_title_from_claude() -> None:
    recorder = ClaudeRecorder(fixture("message_title"))

    title = write_title(recorder.client(USER_KEY), PROMPT)

    assert title == "Stacks and margin questions"
    [request] = recorder.requests
    sent = body(request)
    assert sent["model"] == claude_models.CHAT_TITLE.model
    assert sent["max_tokens"] == 2048
    assert sent["output_config"] == {"effort": "low"}
    assert PROMPT in json.dumps(sent["messages"])
    for name in ("thinking", "budget_tokens", "temperature", "top_p", "top_k", "stream"):
        assert name not in sent


def test_refused_title_is_none() -> None:
    recorder = ClaudeRecorder(fixture("message_refusal"))

    assert write_title(recorder.client(USER_KEY), PROMPT) is None


def test_title_cut_off_at_max_tokens_is_none() -> None:
    response = fixture("message_title")
    recorded = json.loads(response.content)
    recorded["stop_reason"] = "max_tokens"
    recorder = ClaudeRecorder(httpx2.Response(200, json=recorded, headers=response.headers))

    assert write_title(recorder.client(USER_KEY), PROMPT) is None


@pytest.mark.parametrize(
    "text",
    ['"Stacks and margin questions"', "Stacks and margin questions\nSecond line"],
)
def test_title_is_tidied(text: str) -> None:
    response = fixture("message_title")
    recorded = json.loads(response.content)
    recorded["content"][1]["text"] = text
    recorder = ClaudeRecorder(httpx2.Response(200, json=recorded, headers=response.headers))

    assert write_title(recorder.client(USER_KEY), PROMPT) == "Stacks and margin questions"


def test_title_errors_raise_claude_error() -> None:
    recorder = ClaudeRecorder(fixture("error_authentication"))

    with pytest.raises(ClaudeError) as raised:
        write_title(recorder.client(USER_KEY), PROMPT)

    assert raised.value.message == KEY_REJECTED
