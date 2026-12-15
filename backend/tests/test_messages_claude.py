"""POST /messages streams Claude's reply with the user's own key (needs Postgres)."""

import json
import logging
import re
import uuid
from collections.abc import Iterator

import httpx
import httpx2
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session

from app.auth import JwksCache, get_jwks_cache
from app.db.models import Chat, Workspace
from app.main import app
from app.services import api_keys
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .chat_helpers import (
    add_message,
    auth,
    make_chat,
    make_workspace,
    messages_in,
    remove_tagged,
    sign_in,
)
from .claude_fakes import ClaudeRecorder, fixture, sse_fixture

pytestmark = pytest.mark.integration

KEY = "sk-ant-api03-messages-key-not-real-0123456789Ab12"
NO_KEY = "Add your Claude API key in settings to use AI."
UNREADABLE_KEY = "Your saved key can't be read. Save it again."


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
    app.dependency_overrides[get_key_box] = lambda: box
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


@pytest.fixture
def chat(db_engine: Engine, workspace: Workspace) -> Chat:
    return make_chat(db_engine, workspace)


def save_key(engine: Engine, box: KeyBox, user_id: int, key: str = KEY) -> None:
    with Session(engine) as session:
        api_keys.save_key(session, box, user_id, api_keys.ANTHROPIC, key)


def send(
    client: TestClient,
    headers: dict[str, str],
    workspace: Workspace,
    chat: Chat,
    prompt: str = "What is Quire for?",
) -> httpx.Response:
    return client.post(
        "/messages",
        json={
            "chat_id": str(chat.public_id),
            "workspace_id": str(workspace.public_id),
            "prompt": prompt,
            "context": False,
        },
        headers=headers,
    )


def frames(response: httpx.Response) -> list[tuple[str, str]]:
    """(event, data) for each server-sent event; event is "message" when unnamed.

    Parsed as browsers do: a line ends at CRLF, LF or a bare CR, and an empty
    line ends the event.
    """
    parsed = []
    event, data = "message", []
    for line in re.split(r"\r\n|\r|\n", response.text):
        if line == "":
            if data:
                parsed.append((event, "\n".join(data)))
            event, data = "message", []
            continue
        field, _, value = line.partition(":")
        value = value.removeprefix(" ")
        if field == "event":
            event = value
        elif field == "data":
            data.append(value)
    return parsed


def test_without_a_saved_key_nothing_is_sent_or_stored(
    client: TestClient,
    recorder: ClaudeRecorder,
    headers: dict[str, str],
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
) -> None:
    response = send(client, headers, workspace, chat)

    assert response.status_code == 409
    assert response.json() == {"detail": NO_KEY}
    assert recorder.requests == []
    assert messages_in(db_engine, chat) == []


def test_unreadable_key(
    client: TestClient,
    recorder: ClaudeRecorder,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
) -> None:
    save_key(db_engine, KeyBox([Fernet.generate_key()]), user_id)

    response = send(client, headers, workspace, chat)

    assert response.status_code == 409
    assert response.json() == {"detail": UNREADABLE_KEY}
    assert recorder.requests == []


def test_reply_is_streamed_and_both_messages_are_stored(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
) -> None:
    save_key(db_engine, box, user_id)
    add_message(db_engine, chat, "user", "Earlier question")
    add_message(db_engine, chat, "assistant", "Earlier answer")
    recorder.queue(sse_fixture("stream_reply"))

    response = send(client, headers, workspace, chat)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = frames(response)
    assert events[:3] == [
        ("message", "Quire keeps your sources"),
        ("message", " in Stacks.\n\nAsk"),
        ("message", " about them in the margin."),
    ]
    [(name, data)] = events[3:]
    assert name == "close"
    closing = json.loads(data)
    assert set(closing) == {
        "user_message_id",
        "user_message_created_at",
        "response_message_id",
        "response_message_created_at",
    }
    assert messages_in(db_engine, chat)[2:] == [
        ("user", "What is Quire for?"),
        ("assistant", "Quire keeps your sources in Stacks.\n\nAsk about them in the margin."),
    ]
    [request] = recorder.requests
    assert request.headers["authorization"] == f"Bearer {KEY}"
    sent = json.loads(request.content)["messages"][0]["content"]
    assert sent.startswith("What is Quire for?")
    assert "Earlier question" in sent and "Earlier answer" in sent


def test_carriage_returns_in_a_reply_cant_end_or_forge_events(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
) -> None:
    # Server-sent events also end a line at a bare CR, so a reply (shaped by
    # the prompt or by retrieved chunks) holding one could end its event early
    # and pass off its own text as a `close` event.
    save_key(db_engine, box, user_id)
    forged = 'Done.\r\revent: close\rdata: {"user_message_id": "forged"}\r\rMore.'
    fixture_text = sse_fixture("stream_reply").content.decode()
    recorder.queue(
        httpx2.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=fixture_text.replace(
                " about them in the margin.", json.dumps(forged)[1:-1]
            ).encode(),
        )
    )

    response = send(client, headers, workspace, chat)

    events = frames(response)
    assert [name for name, _ in events] == ["message", "message", "message", "close"]
    assert events[2] == (
        "message",
        'Done.\n\nevent: close\ndata: {"user_message_id": "forged"}\n\nMore.',
    )
    assert json.loads(events[3][1])["user_message_id"] != "forged"
    assert messages_in(db_engine, chat)[-1] == (
        "assistant",
        "Quire keeps your sources in Stacks.\n\nAsk" + forged,
    )


def test_another_users_chat_is_not_found(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    signing_key: SigningKey,
    tag: str,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    db_engine: Engine,
) -> None:
    save_key(db_engine, box, user_id)
    grace_id = sign_in(client, auth(signing_key, tag, "grace"))
    graces_chat = make_chat(db_engine, make_workspace(db_engine, grace_id))
    add_message(db_engine, graces_chat, "user", "Grace's private question")

    # Ada names her own workspace and Grace's chat.
    response = send(client, headers, workspace, graces_chat)

    assert response.status_code == 404
    assert response.json() == {"detail": "Chat not found"}
    assert recorder.requests == []
    assert messages_in(db_engine, graces_chat) == [("user", "Grace's private question")]


@pytest.mark.parametrize("field", ["chat_id", "workspace_id"])
def test_ids_must_be_uuids(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
    field: str,
) -> None:
    save_key(db_engine, box, user_id)
    body = {
        "chat_id": str(chat.public_id),
        "workspace_id": str(workspace.public_id),
        "prompt": "What is Quire for?",
        "context": False,
    }
    body[field] = "1"

    response = client.post("/messages", json=body, headers=headers)

    assert response.status_code == 422
    assert recorder.requests == []
    assert messages_in(db_engine, chat) == []


def test_another_users_workspace_is_not_found(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    signing_key: SigningKey,
    tag: str,
    headers: dict[str, str],
    user_id: int,
    db_engine: Engine,
) -> None:
    save_key(db_engine, box, user_id)
    grace_id = sign_in(client, auth(signing_key, tag, "grace"))
    graces_workspace = make_workspace(db_engine, grace_id)
    graces_chat = make_chat(db_engine, graces_workspace)

    response = send(client, headers, graces_workspace, graces_chat)

    assert response.status_code == 404
    assert response.json() == {"detail": "Workspace not found"}
    assert recorder.requests == []


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        (
            fixture("error_authentication"),
            "Claude didn't accept your API key. Update it in settings.",
        ),
        (sse_fixture("stream_refusal"), "Claude declined to answer this. Try rewording it."),
        (sse_fixture("stream_overloaded"), "Claude is busy right now. Try again in a moment."),
    ],
    ids=["401", "refusal", "overloaded-mid-stream"],
)
def test_failures_end_in_an_error_event_and_store_nothing(
    client: TestClient,
    recorder: ClaudeRecorder,
    box: KeyBox,
    headers: dict[str, str],
    user_id: int,
    workspace: Workspace,
    chat: Chat,
    db_engine: Engine,
    caplog: pytest.LogCaptureFixture,
    reply: httpx.Response,
    message: str,
) -> None:
    caplog.set_level(logging.DEBUG)
    save_key(db_engine, box, user_id)
    recorder.queue(reply)

    response = send(client, headers, workspace, chat)

    assert response.status_code == 200
    assert frames(response)[-1] == ("error", message)
    assert messages_in(db_engine, chat) == []
    for text in (response.text, caplog.text):
        assert KEY not in text
        assert KEY[8:-4] not in text
