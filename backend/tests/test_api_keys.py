"""Saving, reading and deleting a user's Claude API key through the API (needs Postgres)."""

import logging
import uuid
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlmodel import Session, delete

from app.auth import JwksCache, get_jwks_cache
from app.db.models import User
from app.main import app
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .claude_fakes import ClaudeRecorder, connection_error, fixture

pytestmark = pytest.mark.integration

PATH = "/me/api-keys/anthropic"
KEY = "sk-ant-api03-integration-key-not-real-0123456789Ab12"
OTHER_KEY = "sk-ant-api03-replacement-key-not-real-9876543210Zz99"


@pytest.fixture
def signing_key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def client(
    signing_key: SigningKey, recorder: ClaudeRecorder, db_engine: Engine
) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[signing_key]))
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A unique marker for this test's users; they (and their keys) are removed after."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        session.exec(delete(User).where(User.email.like(f"%{value}%")))  # type: ignore[attr-defined]
        session.commit()


def auth(signing_key: SigningKey, tag: str, who: str = "ada") -> dict[str, str]:
    token = signing_key.token(sub=f"ba-{who}-{tag}", email=f"{who}-{tag}@example.com")
    return {"Authorization": f"Bearer {token}"}


def saved_rows(engine: Engine, tag: str) -> list[dict[str, Any]]:
    with engine.connect() as connection:
        result = connection.execute(
            text(
                'SELECT k.* FROM user_api_key k JOIN "user" u ON u.id = k.user_id '
                "WHERE u.email LIKE :pattern"
            ),
            {"pattern": f"%{tag}%"},
        )
        return [dict(row._mapping) for row in result]


def put(client: TestClient, headers: dict[str, str], key: str = KEY) -> httpx.Response:
    return client.put(PATH, json={"api_key": key}, headers=headers)


def test_save_then_read_status(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
) -> None:
    headers = auth(signing_key, tag)
    recorder.queue(fixture("models_list"))

    saved = put(client, headers)

    assert saved.status_code == 200
    body = saved.json()
    assert body["provider"] == "anthropic"
    assert body["saved"] is True
    assert body["last_four"] == "Ab12"
    assert body["updated_at"]
    assert KEY not in saved.text
    status = client.get(PATH, headers=headers)
    assert status.status_code == 200
    assert status.json() == body
    [row] = saved_rows(db_engine, tag)
    assert KEY not in str(row)
    assert KEY[8:-4] not in row["ciphertext"]


def test_status_without_a_key(client: TestClient, signing_key: SigningKey, tag: str) -> None:
    response = client.get(PATH, headers=auth(signing_key, tag))

    assert response.status_code == 200
    assert response.json() == {
        "provider": "anthropic",
        "saved": False,
        "last_four": None,
        "updated_at": None,
    }


def test_saving_again_replaces_the_key(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
) -> None:
    headers = auth(signing_key, tag)
    recorder.queue(fixture("models_list"), fixture("models_list"))

    put(client, headers, KEY)
    response = put(client, headers, OTHER_KEY)

    assert response.json()["last_four"] == "Zz99"
    assert len(saved_rows(db_engine, tag)) == 1


def test_rate_limited_key_is_saved(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
) -> None:
    recorder.queue(fixture("error_rate_limit"))

    response = put(client, auth(signing_key, tag))

    assert response.status_code == 200
    assert len(saved_rows(db_engine, tag)) == 1


@pytest.mark.parametrize(
    ("reply", "status_code"),
    [
        (fixture("error_authentication"), 422),
        (fixture("error_permission"), 422),
        (fixture("error_billing"), 422),
        (fixture("error_overloaded"), 503),
        (connection_error(), 503),
    ],
    ids=["rejected", "forbidden", "billing", "overloaded", "connection"],
)
def test_failed_check_saves_nothing_and_keeps_the_old_key(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
    caplog: pytest.LogCaptureFixture,
    reply: Any,
    status_code: int,
) -> None:
    headers = auth(signing_key, tag)
    recorder.queue(fixture("models_list"), reply)
    put(client, headers, KEY)
    caplog.set_level(logging.DEBUG)

    response = put(client, headers, OTHER_KEY)

    assert response.status_code == status_code
    assert OTHER_KEY not in response.text
    assert OTHER_KEY not in caplog.text
    [row] = saved_rows(db_engine, tag)
    assert row["last_four"] == "Ab12"


def test_delete_is_idempotent(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
) -> None:
    headers = auth(signing_key, tag)
    recorder.queue(fixture("models_list"))
    put(client, headers)

    first = client.delete(PATH, headers=headers)
    second = client.delete(PATH, headers=headers)

    assert (first.status_code, second.status_code) == (204, 204)
    assert first.content == b""
    assert saved_rows(db_engine, tag) == []
    assert client.get(PATH, headers=headers).json()["saved"] is False


def test_users_only_see_and_delete_their_own_key(
    client: TestClient,
    recorder: ClaudeRecorder,
    signing_key: SigningKey,
    tag: str,
    db_engine: Engine,
) -> None:
    ada, grace = auth(signing_key, tag, "ada"), auth(signing_key, tag, "grace")
    recorder.queue(fixture("models_list"))
    put(client, ada)

    assert client.get(PATH, headers=grace).json()["saved"] is False
    assert client.delete(PATH, headers=grace).status_code == 204
    assert client.get(PATH, headers=ada).json()["saved"] is True
    assert len(saved_rows(db_engine, tag)) == 1
