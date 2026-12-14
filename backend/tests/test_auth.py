"""Token checks through GET /me. Every case here fails before the database is used."""

import time
from collections.abc import Iterator

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from app.auth import JwksCache, get_jwks_cache
from app.main import app

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey, hs256_token, unsigned_token

INVALID = "Sign-in missing or expired. Sign in again."


@pytest.fixture
def key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def endpoint(key: SigningKey) -> FakeJwksEndpoint:
    return FakeJwksEndpoint(keys=[key])


@pytest.fixture
def client(endpoint: FakeJwksEndpoint) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=endpoint)
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield TestClient(app)
    app.dependency_overrides.clear()


def get_me(client: TestClient, token: str | None, scheme: str = "Bearer") -> httpx.Response:
    headers = {} if token is None else {"Authorization": f"{scheme} {token}"}
    return client.get("/me", headers=headers)


def assert_rejected(response: httpx.Response) -> None:
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert response.json() == {"detail": INVALID}


def test_missing_header_is_rejected(client: TestClient) -> None:
    assert_rejected(get_me(client, None))


def test_other_scheme_is_rejected(client: TestClient, key: SigningKey) -> None:
    assert_rejected(get_me(client, key.token(), scheme="Basic"))


def test_malformed_token_is_rejected(client: TestClient) -> None:
    assert_rejected(get_me(client, "not-a-jwt"))


def test_expired_token_is_rejected(client: TestClient, key: SigningKey) -> None:
    long_ago = int(time.time()) - 3600
    assert_rejected(get_me(client, key.token(iat=long_ago - 900, exp=long_ago)))


def test_wrong_issuer_is_rejected(client: TestClient, key: SigningKey) -> None:
    assert_rejected(get_me(client, key.token(iss="https://someone-else.example")))


def test_wrong_audience_is_rejected(client: TestClient, key: SigningKey) -> None:
    assert_rejected(get_me(client, key.token(aud="another-api")))


@pytest.mark.parametrize("claim", ["exp", "iat", "sub", "iss", "aud"])
def test_token_missing_a_required_claim_is_rejected(
    client: TestClient, key: SigningKey, claim: str
) -> None:
    assert_rejected(get_me(client, key.token(**{claim: None})))


def test_empty_subject_is_rejected(client: TestClient, key: SigningKey) -> None:
    assert_rejected(get_me(client, key.token(sub="")))


def test_token_signed_by_another_key_with_the_same_kid_is_rejected(
    client: TestClient, key: SigningKey
) -> None:
    impostor = SigningKey(kid=key.kid)
    assert_rejected(get_me(client, impostor.token()))


def test_unsigned_alg_none_token_is_rejected(client: TestClient, key: SigningKey) -> None:
    claims = jwt.decode(key.token(), options={"verify_signature": False})
    assert_rejected(get_me(client, unsigned_token({"alg": "none", "kid": key.kid}, claims)))


def test_hs256_token_signed_with_the_public_key_is_rejected(
    client: TestClient, key: SigningKey
) -> None:
    # Algorithm confusion: the public key used as an HMAC secret.
    claims = jwt.decode(key.token(), options={"verify_signature": False})
    header = {"alg": "HS256", "typ": "JWT", "kid": key.kid}
    assert_rejected(get_me(client, hs256_token(header, claims, key.public_bytes)))


def test_unknown_kid_refetches_once_then_rejects(
    client: TestClient, endpoint: FakeJwksEndpoint
) -> None:
    stranger = SigningKey(kid="not-published")

    for _ in range(3):
        assert_rejected(get_me(client, stranger.token()))

    # One fetch to load the keys, one refetch for the unknown kid, then the
    # refetch interval holds back further fetches.
    assert endpoint.calls == 2


def test_jwks_fetch_failure_returns_503(
    client: TestClient, endpoint: FakeJwksEndpoint, key: SigningKey
) -> None:
    endpoint.error = httpx.ConnectError("connection refused")

    response = get_me(client, key.token())

    assert response.status_code == 503
    assert response.json() == {"detail": "Sign-in service unavailable"}


def test_existing_routes_use_the_same_check(client: TestClient) -> None:
    assert_rejected(client.get("/workspaces"))


def test_clerk_webhook_is_gone(client: TestClient) -> None:
    # Users are created on their first signed-in request now, not by a webhook.
    assert client.post("/users", json={"type": "user.created"}).status_code == 404
