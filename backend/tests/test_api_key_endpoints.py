"""PUT /me/api-keys/anthropic paths that end before anything is saved (no database).

Signing in and the key box are stood in for, and Claude is replayed from
tests/fixtures/claude. Saving, reading and deleting are in test_api_keys.py.
"""

import logging
from collections.abc import Iterator

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.auth import get_current_user
from app.db.models import User
from app.main import app
from app.routers.me import ApiKeyIn
from app.services.api_keys import KeyBox, get_key_box, key_box_from_env
from app.services.claude import get_claude_client_factory

from .claude_fakes import ClaudeRecorder, connection_error, fixture, server_error

PATH = "/me/api-keys/anthropic"
KEY = "sk-ant-api03-not-a-real-key-0123456789abcdef"
BAD_FORMAT = (
    "That doesn't look like a Claude API key. Copy it again from the Claude Console "
    "and paste it here."
)
REJECTED = "Claude didn't accept this key. Copy it again from the Claude Console and paste it here."
UNREACHABLE = "Couldn't reach Claude to check the key. Try again."
BILLING = (
    "There's a billing problem with this key's Claude account. Fix it in the Claude Console, "
    "then save the key again."
)
NOT_CONFIGURED = "Saving API keys isn't set up on this server."


@pytest.fixture
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def client(recorder: ClaudeRecorder) -> Iterator[TestClient]:
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_current_user] = lambda: User(id=1, email="ada@example.com")
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def logs(caplog: pytest.LogCaptureFixture) -> pytest.LogCaptureFixture:
    caplog.set_level(logging.DEBUG)
    for name in ("anthropic", "httpx2", "httpcore2", "httpx", "app", "fastapi", "uvicorn"):
        caplog.set_level(logging.DEBUG, logger=name)
    return caplog


def put(client: TestClient, body: object) -> httpx.Response:
    return client.put(PATH, json=body)


def assert_key_hidden(response: httpx.Response, logs: pytest.LogCaptureFixture, key: str) -> None:
    for text in (response.text, logs.text):
        assert key not in text
        assert key.strip()[4:-4] not in text


@pytest.mark.parametrize(
    "api_key",
    [
        "sk-ant-short",
        "x" * 301,
        "sk-ant-api03 has spaces 0123456789",
        "   ",
        "",
        # Characters a header can't carry. The SDK would log the failed request,
        # key included, at DEBUG, or fail with a 500.
        "sk-ant-api03-nul-in-key-\x000123456789",
        "sk-ant-api03-del-in-key-\x7f0123456789",
        "sk-ant-api03-zero-width-space\u200b0123456789",
        "sk-ant-api03-accent-\u00e9-0123456789",
    ],
    ids=[
        "short",
        "long",
        "inner-space",
        "blank",
        "empty",
        "nul",
        "del",
        "zero-width-space",
        "non-ascii",
    ],
)
def test_badly_formed_key_is_refused_before_claude(
    client: TestClient, recorder: ClaudeRecorder, logs: pytest.LogCaptureFixture, api_key: str
) -> None:
    response = put(client, {"api_key": api_key})

    assert response.status_code == 422
    assert response.json() == {"detail": BAD_FORMAT}
    assert recorder.requests == []
    if api_key.strip():
        assert_key_hidden(response, logs, api_key)


def test_surrounding_whitespace_is_ignored(client: TestClient) -> None:
    recorder = ClaudeRecorder(fixture("error_authentication"))
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

    put(client, {"api_key": f"  {KEY}\n"})

    [request] = recorder.requests
    assert request.headers["authorization"] == f"Bearer {KEY}"


@pytest.mark.parametrize(
    "body",
    [
        {"key": KEY},
        {"api_key": KEY, "extra": KEY},
        {"api_key": [KEY]},
        {"api_key": {"value": KEY}},
        KEY,
        [KEY],
    ],
    ids=["wrong-field", "extra-field", "list", "object", "bare-string", "bare-list"],
)
def test_malformed_body_is_not_echoed(
    client: TestClient, recorder: ClaudeRecorder, logs: pytest.LogCaptureFixture, body: object
) -> None:
    response = put(client, body)

    assert response.status_code == 422
    assert recorder.requests == []
    assert_key_hidden(response, logs, KEY)


def test_invalid_json_is_not_echoed(client: TestClient, logs: pytest.LogCaptureFixture) -> None:
    response = client.put(
        PATH, content=f'{{"api_key": "{KEY}"', headers={"content-type": "application/json"}
    )

    assert response.status_code == 422
    assert_key_hidden(response, logs, KEY)


@pytest.mark.parametrize("name", ["error_authentication", "error_permission"])
def test_key_claude_rejects_is_a_422(
    client: TestClient, logs: pytest.LogCaptureFixture, name: str
) -> None:
    recorder = ClaudeRecorder(fixture(name))
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

    response = put(client, {"api_key": KEY})

    assert response.status_code == 422
    assert response.json() == {"detail": REJECTED}
    assert_key_hidden(response, logs, KEY)


def test_billing_problem_is_a_422_with_its_own_message(
    client: TestClient, logs: pytest.LogCaptureFixture
) -> None:
    recorder = ClaudeRecorder(fixture("error_billing"))
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

    response = put(client, {"api_key": KEY})

    assert response.status_code == 422
    assert response.json() == {"detail": BILLING}
    assert_key_hidden(response, logs, KEY)


@pytest.mark.parametrize(
    "reply",
    [fixture("error_overloaded"), server_error(500), connection_error()],
    ids=["overloaded", "500", "connection"],
)
def test_claude_unreachable_is_a_503(
    client: TestClient, logs: pytest.LogCaptureFixture, reply: object
) -> None:
    recorder = ClaudeRecorder(reply)  # type: ignore[arg-type]
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client

    response = put(client, {"api_key": KEY})

    assert response.status_code == 503
    assert response.json() == {"detail": UNREACHABLE}
    assert_key_hidden(response, logs, KEY)


def test_unconfigured_encryption_is_a_503_before_claude(
    client: TestClient,
    recorder: ClaudeRecorder,
    logs: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del app.dependency_overrides[get_key_box]
    monkeypatch.delenv("API_KEY_ENCRYPTION_KEYS", raising=False)
    key_box_from_env.cache_clear()

    response = put(client, {"api_key": KEY})

    key_box_from_env.cache_clear()
    assert response.status_code == 503
    assert response.json() == {"detail": NOT_CONFIGURED}
    assert recorder.requests == []
    assert_key_hidden(response, logs, KEY)


def test_request_model_hides_the_key() -> None:
    body = ApiKeyIn(api_key=KEY)  # type: ignore[arg-type]

    assert KEY not in repr(body)
    assert KEY not in str(body)
    assert KEY not in repr(body.model_dump())
    assert body.api_key.get_secret_value() == KEY
