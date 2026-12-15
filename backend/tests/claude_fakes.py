"""A stand-in for the Claude API that replays recorded responses (tests/fixtures/claude).

    recorder = ClaudeRecorder(fixture("models_list"))
    client = recorder.client("sk-ant-...")       # an anthropic.Anthropic
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

Every request the SDK sends is kept in `recorder.requests`. Nothing reaches the
network: the SDK's HTTP client gets an httpx2 MockTransport.
"""

import json
from collections import deque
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


Reply = httpx2.Response | Exception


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
        if isinstance(reply, Exception):
            raise reply
        return reply

    def http_client(self) -> httpx2.Client:
        return anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(self._handle))

    def client(self, api_key: str) -> anthropic.Anthropic:
        """Same signature as make_client, so it can stand in for the client factory."""
        return make_client(api_key, http_client=self.http_client())
