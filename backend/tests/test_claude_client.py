"""The Claude client is built from the user's own key, and key checks map errors to outcomes."""

import logging

import httpx2
import pytest

from app.services.claude import (
    ClaudeBillingError,
    ClaudeKeyRejectedError,
    ClaudeUnavailableError,
    check_api_key,
    get_claude_client_factory,
    make_client,
)

from .claude_fakes import ClaudeRecorder, connection_error, fixture, server_error

USER_KEY = "sk-ant-api03-user-key-not-real-0123456789"
ENV_KEY = "sk-ant-api03-env-key-not-real-9876543210"


@pytest.mark.parametrize("api_key", ["", None])
def test_empty_key_raises(api_key: str | None) -> None:
    with pytest.raises(ValueError):
        make_client(api_key)  # type: ignore[arg-type]


def test_factory_dependency_is_make_client() -> None:
    assert get_claude_client_factory() is make_client


def test_request_carries_the_users_key_not_the_environments(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", ENV_KEY)
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", ENV_KEY)
    recorder = ClaudeRecorder(fixture("models_list"))

    check_api_key(recorder.client(USER_KEY))

    [request] = recorder.requests
    assert request.headers["authorization"] == f"Bearer {USER_KEY}"
    assert ENV_KEY not in str(request.headers)
    assert request.method == "GET"
    assert request.url.path == "/v1/models"
    assert request.url.params["limit"] == "1"


def test_key_check_does_not_retry_and_has_a_short_timeout() -> None:
    recorder = ClaudeRecorder(server_error(500))

    with pytest.raises(ClaudeUnavailableError):
        check_api_key(recorder.client(USER_KEY))

    [request] = recorder.requests  # one request: no retries
    timeout = request.extensions["timeout"]
    assert timeout["read"] == 10.0
    assert timeout["connect"] <= 10.0


@pytest.mark.parametrize("name", ["error_authentication", "error_permission"])
def test_rejected_key(name: str) -> None:
    recorder = ClaudeRecorder(fixture(name))

    with pytest.raises(ClaudeKeyRejectedError):
        check_api_key(recorder.client(USER_KEY))


def test_billing_problem_is_its_own_error() -> None:
    # A 402 isn't Claude being unreachable: the account behind the key has to fix billing.
    recorder = ClaudeRecorder(fixture("error_billing"))

    with pytest.raises(ClaudeBillingError) as raised:
        check_api_key(recorder.client(USER_KEY))

    assert raised.value.__cause__ is None


def test_rate_limited_key_is_accepted() -> None:
    # A 429 means the API recognised the key; it is just busy.
    recorder = ClaudeRecorder(fixture("error_rate_limit"))

    check_api_key(recorder.client(USER_KEY))


@pytest.mark.parametrize(
    "reply",
    [
        fixture("error_overloaded"),
        server_error(500),
        server_error(503),
        connection_error(),
        httpx2.ReadTimeout("timed out"),
    ],
    ids=["overloaded", "500", "503", "connection", "timeout"],
)
def test_unreachable_claude(reply: httpx2.Response | Exception) -> None:
    recorder = ClaudeRecorder(reply)

    with pytest.raises(ClaudeUnavailableError):
        check_api_key(recorder.client(USER_KEY))


@pytest.mark.parametrize(
    "reply",
    [
        fixture("models_list"),
        fixture("error_authentication"),
        server_error(500),
        connection_error(),
    ],
    ids=["ok", "rejected", "500", "connection"],
)
def test_key_never_reaches_the_logs(
    caplog: pytest.LogCaptureFixture, reply: httpx2.Response | Exception
) -> None:
    caplog.set_level(logging.DEBUG)
    for name in ("anthropic", "httpx2", "httpcore2", "app"):
        caplog.set_level(logging.DEBUG, logger=name)
    recorder = ClaudeRecorder(reply)

    try:
        check_api_key(recorder.client(USER_KEY))
    except (ClaudeKeyRejectedError, ClaudeUnavailableError) as error:
        assert USER_KEY not in str(error)
        assert error.__cause__ is None

    assert caplog.records, "expected the SDK to log at DEBUG"
    assert USER_KEY not in caplog.text
    assert USER_KEY[-8:] not in caplog.text
