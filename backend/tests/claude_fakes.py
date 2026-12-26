"""A stand-in for the Claude API that replays recorded responses (tests/fixtures/claude).

    recorder = ClaudeRecorder(fixture("models_list"))
    client = recorder.client("sk-ant-...")       # an anthropic.Anthropic
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

Every request the SDK sends is kept in `recorder.requests`. Nothing reaches the
network: the SDK's HTTP client gets an httpx2 MockTransport.
"""

import json
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import anthropic
import httpx2

from app.services.claude import make_client

FIXTURES = Path(__file__).parent / "fixtures" / "claude"


def fixture(name: str) -> httpx2.Response:
    """A recorded response, by file name without `.json`."""
    recorded: dict[str, Any] = json.loads((FIXTURES / f"{name}.json").read_text())
    return httpx2.Response(
        recorded["status"],
        headers=recorded["headers"],
        content=json.dumps(recorded["body"]).encode(),
    )


def sse_fixture(name: str) -> httpx2.Response:
    """A recorded streaming response (server-sent events), by file name without `.sse`."""
    return httpx2.Response(
        200,
        headers={"content-type": "text/event-stream", "request-id": f"req_fixture_{name}"},
        content=(FIXTURES / f"{name}.sse").read_bytes(),
    )


def not_retried(response: httpx2.Response) -> httpx2.Response:
    """The response with the API's `x-should-retry: false`, so the SDK raises at once.

    The API sends this header itself; tests add it to errors the SDK would
    otherwise retry (429, 5xx) so one queued reply is enough.
    """
    response.headers["x-should-retry"] = "false"
    return response


def server_error(status: int = 500) -> httpx2.Response:
    body = {"type": "error", "error": {"type": "api_error", "message": "Internal server error"}}
    return httpx2.Response(status, json=body, headers={"request-id": "req_fixture_api_error"})


def connection_error() -> httpx2.ConnectError:
    return httpx2.ConnectError("Connection refused")


@dataclass(frozen=True)
class Delayed:
    """A reply the transport sends only after `seconds`: Claude taking its time."""

    response: httpx2.Response
    seconds: float


def delayed(response: httpx2.Response, seconds: float) -> Delayed:
    return Delayed(response, seconds)


Reply = httpx2.Response | Exception | Delayed


class ClaudeRecorder:
    """Answers each request with the next reply given, and records the request.

    A reply is a response, or an exception to raise as the transport would
    (httpx2.ConnectError, httpx2.ReadTimeout). Running out of replies fails
    the test, so an unexpected extra request (a retry) is caught.
    """

    def __init__(self, *replies: Reply) -> None:
        self._replies: deque[Reply] = deque(replies)
        self.requests: list[httpx2.Request] = []

    def queue(self, *replies: Reply) -> None:
        """Add replies for later requests."""
        self._replies.extend(replies)

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if not self._replies:
            raise AssertionError(f"unexpected Claude request: {request.method} {request.url}")
        reply = self._replies.popleft()
        if isinstance(reply, Delayed):
            time.sleep(reply.seconds)
            return reply.response
        if isinstance(reply, Exception):
            raise reply
        return reply

    def http_client(self) -> httpx2.Client:
        return anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(self._handle))

    def client(self, api_key: str) -> anthropic.Anthropic:
        """Same signature as make_client, so it can stand in for the client factory."""
        return make_client(api_key, http_client=self.http_client())


def _event(kind: str, data: dict[str, Any]) -> str:
    return f"event: {kind}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


def text_stream(
    text: str,
    *,
    stop_reason: str = "end_turn",
    model: str = "claude-opus-5-6",
    fallback_from: str | None = None,
) -> httpx2.Response:
    """A streamed reply whose one text block is `text`, in the API's documented event shape.

    For variations on a recorded fixture (other structured output, an invalid
    one) without a file for each. With `fallback_from`, that model declined
    before writing anything and `model` (a server-side fallback) wrote `text`:
    the reply then starts with a `fallback` block, as the API sends it.
    """
    usage = {"input_tokens": 42, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
    message = {
        "id": "msg_fixture_text_stream",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [],
        "stop_reason": None,
        "stop_sequence": None,
        "stop_details": None,
        "usage": {**usage, "output_tokens": 1},
    }
    fallback = ""
    index = 0
    if fallback_from is not None:
        block = {
            "type": "fallback",
            "from": {"model": fallback_from},
            "to": {"model": model},
            "trigger": {"type": "refusal", "category": None},
        }
        fallback = _event(
            "content_block_start",
            {"type": "content_block_start", "index": 0, "content_block": block},
        ) + _event("content_block_stop", {"type": "content_block_stop", "index": 0})
        index = 1
    body = (
        _event("message_start", {"type": "message_start", "message": message})
        + fallback
        + _event(
            "content_block_start",
            {
                "type": "content_block_start",
                "index": index,
                "content_block": {"type": "text", "text": ""},
            },
        )
        + _event(
            "content_block_delta",
            {
                "type": "content_block_delta",
                "index": index,
                "delta": {"type": "text_delta", "text": text},
            },
        )
        + _event("content_block_stop", {"type": "content_block_stop", "index": index})
        + _event(
            "message_delta",
            {
                "type": "message_delta",
                "delta": {"stop_reason": stop_reason, "stop_sequence": None, "stop_details": None},
                "usage": {**usage, "output_tokens": 20},
            },
        )
        + _event("message_stop", {"type": "message_stop"})
    )
    return httpx2.Response(
        200,
        headers={"content-type": "text/event-stream", "request-id": "req_fixture_text_stream"},
        content=body.encode(),
    )


def blocks_stream(
    *blocks: tuple[Any, ...],
    stop_reason: str = "end_turn",
    model: str = "claude-opus-5-6",
) -> httpx2.Response:
    """A streamed reply built block by block, in the API's documented event shape.

    Each block is `("thinking",)`, `("text", [delta, ...])` (one text_delta
    per item, so a test can choose where the deltas split) or
    `("fallback", from_model, to_model)`, which marks a mid-output fallback, or
    `("cited", text, document_index, start_block_index, end_block_index)`, a text
    block citing that range of one document, as Ask's answers do.
    """
    usage = {"input_tokens": 42, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
    message = {
        "id": "msg_fixture_blocks_stream",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [],
        "stop_reason": None,
        "stop_sequence": None,
        "stop_details": None,
        "usage": {**usage, "output_tokens": 1},
    }
    body = _event("message_start", {"type": "message_start", "message": message})
    for index, block in enumerate(blocks):
        kind = block[0]
        deltas: list[dict[str, Any]] = []
        start: dict[str, Any]
        if kind == "thinking":
            start = {"type": "thinking", "thinking": "", "signature": ""}
            deltas = [{"type": "signature_delta", "signature": "EqQBfixturesignatureonly"}]
        elif kind == "text":
            start = {"type": "text", "text": ""}
            deltas = [{"type": "text_delta", "text": text} for text in block[1]]
        elif kind == "cited":
            start = {"type": "text", "text": ""}
            citation = {
                "type": "content_block_location",
                "cited_text": "(the model's own copy of the passage)",
                "document_index": block[2],
                "document_title": "Any title",
                "start_block_index": block[3],
                "end_block_index": block[4],
            }
            deltas = [
                {"type": "text_delta", "text": block[1]},
                {"type": "citations_delta", "citation": citation},
            ]
        elif kind == "fallback":
            start = {
                "type": "fallback",
                "from": {"model": block[1]},
                "to": {"model": block[2]},
                "trigger": {"type": "refusal", "category": None},
            }
        else:
            raise ValueError(f"unknown block kind {kind}")
        body += _event(
            "content_block_start",
            {"type": "content_block_start", "index": index, "content_block": start},
        )
        for delta in deltas:
            body += _event(
                "content_block_delta",
                {"type": "content_block_delta", "index": index, "delta": delta},
            )
        body += _event("content_block_stop", {"type": "content_block_stop", "index": index})
    body += _event(
        "message_delta",
        {
            "type": "message_delta",
            "delta": {"stop_reason": stop_reason, "stop_sequence": None, "stop_details": None},
            "usage": {**usage, "output_tokens": 20},
        },
    ) + _event("message_stop", {"type": "message_stop"})
    return httpx2.Response(
        200,
        headers={"content-type": "text/event-stream", "request-id": "req_fixture_blocks_stream"},
        content=body.encode(),
    )
