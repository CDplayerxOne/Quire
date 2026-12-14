from typing import Any

import httpx
import pytest

from app.auth import (
    JWKS_FAILURE_BACKOFF,
    JWKS_MAX_AGE,
    InvalidTokenError,
    JwksCache,
    JwksUnavailableError,
    verify_token,
)

from .auth_helpers import SETTINGS, FakeClock, FakeJwksEndpoint, SigningKey


def make_cache(endpoint: FakeJwksEndpoint, clock: FakeClock) -> JwksCache:
    return JwksCache(
        SETTINGS.jwks_url,
        fetcher=endpoint,
        min_refetch_interval=SETTINGS.min_refetch_interval,
        clock=clock,
    )


def test_valid_token_returns_its_claims() -> None:
    key = SigningKey(kid="key-1")
    cache = make_cache(FakeJwksEndpoint(keys=[key]), FakeClock())

    claims = verify_token(key.token(), cache, SETTINGS)

    assert claims["sub"] == "ba-user-1"
    assert claims["email"] == "ada@example.com"
    assert claims["name"] == "Ada Lovelace"


def test_keys_are_fetched_once_and_cached() -> None:
    key = SigningKey(kid="key-1")
    endpoint = FakeJwksEndpoint(keys=[key])
    cache = make_cache(endpoint, FakeClock())

    for _ in range(3):
        verify_token(key.token(), cache, SETTINGS)

    assert endpoint.calls == 1


def test_rotated_key_is_picked_up_with_one_refetch() -> None:
    old, new = SigningKey(kid="old"), SigningKey(kid="new")
    endpoint = FakeJwksEndpoint(keys=[old])
    cache = make_cache(endpoint, FakeClock())
    verify_token(old.token(), cache, SETTINGS)

    endpoint.keys = [old, new]
    claims = verify_token(new.token(sub="after-rotation"), cache, SETTINGS)

    assert claims["sub"] == "after-rotation"
    assert endpoint.calls == 2


def test_unknown_kid_refetches_again_only_after_the_interval() -> None:
    known, stranger = SigningKey(kid="known"), SigningKey(kid="stranger")
    endpoint = FakeJwksEndpoint(keys=[known])
    clock = FakeClock()
    cache = make_cache(endpoint, clock)

    verify_token(known.token(), cache, SETTINGS)

    for _ in range(5):
        with pytest.raises(InvalidTokenError):
            verify_token(stranger.token(), cache, SETTINGS)
    assert endpoint.calls == 2

    clock.now += SETTINGS.min_refetch_interval
    with pytest.raises(InvalidTokenError):
        verify_token(stranger.token(), cache, SETTINGS)
    assert endpoint.calls == 3


def test_fetch_failure_raises_unavailable() -> None:
    key = SigningKey(kid="key-1")
    endpoint = FakeJwksEndpoint(keys=[key], error=httpx.ConnectTimeout("timed out"))
    cache = make_cache(endpoint, FakeClock())

    with pytest.raises(JwksUnavailableError):
        verify_token(key.token(), cache, SETTINGS)


def test_cache_recovers_once_the_endpoint_is_back() -> None:
    key = SigningKey(kid="key-1")
    endpoint = FakeJwksEndpoint(keys=[key], error=httpx.ConnectError("down"))
    clock = FakeClock()
    cache = make_cache(endpoint, clock)
    with pytest.raises(JwksUnavailableError):
        verify_token(key.token(), cache, SETTINGS)

    endpoint.error = None
    clock.now += JWKS_FAILURE_BACKOFF

    assert verify_token(key.token(), cache, SETTINGS)["sub"] == "ba-user-1"


def test_failed_first_fetch_is_not_retried_on_every_request() -> None:
    # While the auth server is down, each request would otherwise wait on its
    # own fetch timeout, one at a time behind the cache's lock.
    key = SigningKey(kid="key-1")
    endpoint = FakeJwksEndpoint(keys=[key], error=httpx.ConnectTimeout("timed out"))
    clock = FakeClock()
    cache = make_cache(endpoint, clock)

    for _ in range(5):
        with pytest.raises(JwksUnavailableError):
            verify_token(key.token(), cache, SETTINGS)
    assert endpoint.calls == 1

    clock.now += JWKS_FAILURE_BACKOFF
    with pytest.raises(JwksUnavailableError):
        verify_token(key.token(), cache, SETTINGS)
    assert endpoint.calls == 2


def test_cached_keys_are_refreshed_so_a_removed_key_stops_verifying() -> None:
    old, new = SigningKey(kid="old"), SigningKey(kid="new")
    endpoint = FakeJwksEndpoint(keys=[old, new])
    clock = FakeClock()
    cache = make_cache(endpoint, clock)
    verify_token(old.token(), cache, SETTINGS)

    endpoint.keys = [new]
    clock.now += JWKS_MAX_AGE - 1
    verify_token(old.token(), cache, SETTINGS)
    assert endpoint.calls == 1

    clock.now += 1
    with pytest.raises(InvalidTokenError):
        verify_token(old.token(), cache, SETTINGS)
    assert endpoint.calls == 2


def test_failed_refresh_keeps_the_cached_keys() -> None:
    key = SigningKey(kid="key-1")
    endpoint = FakeJwksEndpoint(keys=[key])
    clock = FakeClock()
    cache = make_cache(endpoint, clock)
    verify_token(key.token(), cache, SETTINGS)

    endpoint.error = httpx.ConnectError("down")
    clock.now += JWKS_MAX_AGE
    for _ in range(3):
        assert verify_token(key.token(), cache, SETTINGS)["sub"] == "ba-user-1"

    # One failed refresh, then no more until the refetch interval has passed.
    assert endpoint.calls == 2


def test_keys_that_are_not_ed25519_are_ignored() -> None:
    key = SigningKey(kid="key-1")

    def fetcher(url: str) -> dict[str, Any]:
        # A symmetric key under the same kid must never be used to verify.
        return {
            "keys": [
                {"kty": "oct", "kid": "key-1", "k": "c2VjcmV0"},
                {"kty": "RSA", "kid": "rsa", "n": "not-a-key", "e": "AQAB"},
                {"kid": "no-kty"},
                key.jwk,
            ]
        }

    cache = JwksCache(SETTINGS.jwks_url, fetcher=fetcher, clock=FakeClock())

    assert verify_token(key.token(), cache, SETTINGS)["sub"] == "ba-user-1"


def test_a_symmetric_key_alone_never_verifies() -> None:
    key = SigningKey(kid="key-1")

    def fetcher(url: str) -> dict[str, Any]:
        return {"keys": [{"kty": "oct", "kid": "key-1", "k": "c2VjcmV0"}]}

    cache = JwksCache(SETTINGS.jwks_url, fetcher=fetcher, clock=FakeClock())

    with pytest.raises(InvalidTokenError):
        verify_token(key.token(), cache, SETTINGS)
