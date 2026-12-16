"""A new chat gets a title from Claude, written with the user's own key (needs Postgres)."""

import json
import uuid
from collections.abc import Iterator

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session

from app.auth import JwksCache, get_jwks_cache
from app.db.models import Workspace
from app.main import app
from app.services import api_keys
from app.services.api_keys import KeyBox, get_key_box_if_configured
from app.services.claude import get_claude_client_factory

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .chat_helpers import auth, chat_name, make_workspace, remove_tagged, sign_in
from .claude_fakes import ClaudeRecorder, fixture

pytestmark = pytest.mark.integration

KEY = "sk-ant-api03-chats-key-not-real-0123456789Ab12"


@pytest.fixture
def signing_key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def box() -> KeyBox:
    return KeyBox([Fernet.generate_key()])


@pytest.fixture
def client(
    signing_key: SigningKey, recorder: ClaudeRecorder, box: KeyBox, db_engine: Engine
) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[signing_key]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box_if_configured] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    value = uuid.uuid4().hex[:12]
    yield value
    remove_tagged(db_engine, value)


@pytest.fixture
def headers(signing_key: SigningKey, tag: str) -> dict[str, str]:
    return auth(signing_key, tag)


@pytest.fixture
def user_id(client: TestClient, headers: dict[str, str]) -> int:
    return sign_in(client, headers)


@pytest.fixture
def workspace(db_engine: Engine, user_id: int) -> Workspace:
    return make_workspace(db_engine, user_id)


def create_chat(
    client: TestClient, headers: dict[str, str], workspace: Workspace, prompt: str | None
) -> httpx.Response:
    body: dict[str, str] = {"name": "New chat"}
    if prompt is not None:
        body["prompt"] = prompt
    return client.post(f"/chats/{workspace.public_id}", json=body, headers=headers)


def test_title_is_written_with_the_users_key(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    db_engine: Engine,
) -> None:
    with Session(db_engine) as session:
        api_keys.save_key(session, box, user_id, api_keys.ANTHROPIC, KEY)
    recorder.queue(fixture("message_title"))

    # TestClient runs background tasks before it returns the response.
    response = create_chat(client, headers, workspace, "How do Stacks work?")

    assert response.status_code == 200
    assert response.json()["name"] == "New chat"
    assert chat_name(db_engine, response.json()["chat_id"]) == "Stacks and margin questions"
    [request] = recorder.requests
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert "How do Stacks work?" in json.dumps(json.loads(request.content)["messages"])


def test_without_a_key_the_chat_keeps_its_name(
    client: TestClient,
    recorder: ClaudeRecorder,
    headers: dict[str, str],
    workspace: Workspace,
    db_engine: Engine,
) -> None:
    response = create_chat(client, headers, workspace, "How do Stacks work?")

    assert response.status_code == 200
    assert chat_name(db_engine, response.json()["chat_id"]) == "New chat"
    assert recorder.requests == []


def test_a_declined_title_keeps_the_name(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    db_engine: Engine,
) -> None:
    with Session(db_engine) as session:
        api_keys.save_key(session, box, user_id, api_keys.ANTHROPIC, KEY)
    recorder.queue(fixture("message_refusal"))

    response = create_chat(client, headers, workspace, "How do Stacks work?")

    assert chat_name(db_engine, response.json()["chat_id"]) == "New chat"


def test_without_key_storage_configured_the_chat_is_still_created(
    client: TestClient,
    recorder: ClaudeRecorder,
    headers: dict[str, str],
    workspace: Workspace,
    db_engine: Engine,
) -> None:
    app.dependency_overrides[get_key_box_if_configured] = lambda: None

    response = create_chat(client, headers, workspace, "How do Stacks work?")

    assert response.status_code == 200
    assert chat_name(db_engine, response.json()["chat_id"]) == "New chat"
    assert recorder.requests == []
