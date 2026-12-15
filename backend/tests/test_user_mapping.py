"""Signed-in users map to rows in the backend's user table (needs Postgres)."""

import uuid
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func
from sqlmodel import Session, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import User
from app.main import app

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey

pytestmark = pytest.mark.integration


@pytest.fixture
def key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def endpoint(key: SigningKey) -> FakeJwksEndpoint:
    return FakeJwksEndpoint(keys=[key])


@pytest.fixture
def client(endpoint: FakeJwksEndpoint, db_engine: Engine) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=endpoint)
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A unique marker for this test's subjects and emails; its rows are removed after."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        session.exec(delete(User).where(User.email.like(f"%{value}%")))  # type: ignore[attr-defined]
        session.commit()


def me(client: TestClient, token: str) -> httpx.Response:
    return client.get("/me", headers={"Authorization": f"Bearer {token}"})


def users_with_email(engine: Engine, email: str) -> list[User]:
    with Session(engine) as session:
        return list(session.exec(select(User).where(func.lower(User.email) == email.lower())))


def test_first_request_creates_the_user(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    email = f"new-{tag}@example.com"

    response = me(client, key.token(sub=f"ba-{tag}", email=email, name="Ada Lovelace"))

    assert response.status_code == 200
    body = response.json()
    assert body["email"] == email
    assert body["username"] == "Ada Lovelace"
    [user] = users_with_email(db_engine, email)
    assert body["id"] == user.id
    assert user.auth_user_id == f"ba-{tag}"


def test_same_subject_reuses_the_user(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    token = key.token(sub=f"ba-{tag}", email=f"same-{tag}@example.com")

    first = me(client, token).json()
    second = me(client, token).json()

    assert first["id"] == second["id"]
    assert len(users_with_email(db_engine, f"same-{tag}@example.com")) == 1


def add_legacy_user(engine: Engine, email: str, tag: str) -> int:
    """A row from before Better Auth: it has an email but no auth_user_id."""
    with Session(engine) as session:
        legacy = User(email=email, username="legacy", clerk_id=f"user_{tag}")
        session.add(legacy)
        session.commit()
        assert legacy.id is not None
        return legacy.id


def test_existing_unlinked_row_is_linked_by_verified_email(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    email = f"legacy-{tag}@example.com"
    legacy_id = add_legacy_user(db_engine, email, tag)

    response = me(client, key.token(sub=f"ba-{tag}", email=email.upper(), emailVerified=True))

    assert response.status_code == 200
    assert response.json()["id"] == legacy_id
    [user] = users_with_email(db_engine, email)
    assert user.auth_user_id == f"ba-{tag}"
    assert user.clerk_id == f"user_{tag}"


@pytest.mark.parametrize(
    "email_verified",
    [False, None, "true", 1],
    ids=["false", "missing", "string", "number"],
)
def test_unverified_email_does_not_link_an_existing_row(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine, email_verified: object
) -> None:
    email = f"legacy-{tag}@example.com"
    legacy_id = add_legacy_user(db_engine, email, tag)

    response = me(client, key.token(sub=f"ba-{tag}", email=email, emailVerified=email_verified))

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "An account with this email already exists. Sign in with Google to link it."
    )
    [user] = users_with_email(db_engine, email)
    assert user.id == legacy_id
    assert user.auth_user_id is None


def test_unverified_new_email_creates_a_user(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    email = f"password-{tag}@example.com"

    response = me(client, key.token(sub=f"ba-{tag}", email=email, emailVerified=False))

    assert response.status_code == 200
    [user] = users_with_email(db_engine, email)
    assert response.json()["id"] == user.id
    assert user.auth_user_id == f"ba-{tag}"


def test_linked_user_keeps_its_row_with_an_unverified_token(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    email = f"linked-{tag}@example.com"
    first = me(client, key.token(sub=f"ba-{tag}", email=email, emailVerified=True)).json()

    response = me(client, key.token(sub=f"ba-{tag}", email=email, emailVerified=None))

    assert response.status_code == 200
    assert response.json()["id"] == first["id"]


def test_row_linked_to_another_subject_is_not_taken_over(
    client: TestClient, key: SigningKey, tag: str, db_engine: Engine
) -> None:
    email = f"taken-{tag}@example.com"
    me(client, key.token(sub=f"ba-first-{tag}", email=email))

    response = me(client, key.token(sub=f"ba-second-{tag}", email=email))

    assert response.status_code == 409
    [user] = users_with_email(db_engine, email)
    assert user.auth_user_id == f"ba-first-{tag}"


def test_token_without_email_cannot_create_a_user(
    client: TestClient, key: SigningKey, tag: str
) -> None:
    response = me(client, key.token(sub=f"ba-{tag}", email=None))

    assert response.status_code == 401


def test_rotated_signing_key_is_accepted(
    client: TestClient, key: SigningKey, endpoint: FakeJwksEndpoint, tag: str
) -> None:
    token = key.token(sub=f"ba-{tag}", email=f"rotate-{tag}@example.com")
    assert me(client, token).status_code == 200

    rotated = SigningKey(kid="key-2")
    endpoint.keys = [key, rotated]
    response = me(client, rotated.token(sub=f"ba-{tag}", email=f"rotate-{tag}@example.com"))

    assert response.status_code == 200
    assert endpoint.calls == 2
