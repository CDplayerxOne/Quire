"""Checks the JWTs that Better Auth issues and maps them to backend users.

Better Auth runs in Next.js. Its jwt plugin signs short-lived tokens with an
Ed25519 key and publishes the public keys as a JWKS. FastAPI only needs those
public keys: it never reads Better Auth's tables or shares a secret with it.
"""

import logging
import threading
import time
from collections.abc import Callable
from typing import Annotated, Any

import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import AuthSettings, auth_settings
from .db.database import SessionDep
from .db.models import User
from .services.auth_users import (
    EmailLinkedElsewhereError,
    MissingEmailError,
    UnverifiedEmailError,
    user_for_claims,
)

logger = logging.getLogger(__name__)

# The only algorithm accepted, whatever a token's header says. Better Auth's
# jwt plugin is configured to sign with EdDSA (Ed25519).
ALGORITHM = "EdDSA"
REQUIRED_CLAIMS = ["exp", "iat", "sub", "iss", "aud"]

# Cached keys are refetched once they are this old, so a key Better Auth no
# longer publishes (rotated out or revoked) stops verifying tokens.
JWKS_MAX_AGE = 600.0
# After a failed fetch with no keys cached, requests fail fast for this long
# instead of each one waiting on its own fetch timeout.
JWKS_FAILURE_BACKOFF = 5.0

INVALID_TOKEN_DETAIL = "Sign-in missing or expired. Sign in again."
UNAVAILABLE_DETAIL = "Sign-in service unavailable"

Jwks = dict[str, Any]
JwksFetcher = Callable[[str], Jwks]


class InvalidTokenError(Exception):
    """The token can't be trusted. The reason is kept out of responses."""


class JwksUnavailableError(Exception):
    """The JWKS couldn't be fetched, so no token can be checked right now."""


def fetch_jwks(url: str) -> Jwks:
    response = httpx.get(url, timeout=5.0)
    response.raise_for_status()
    body = response.json()
    if not isinstance(body, dict):
        raise ValueError("JWKS response is not a JSON object")
    return body


def _ed25519_keys(jwks: Jwks) -> dict[str, jwt.PyJWK]:
    keys: dict[str, jwt.PyJWK] = {}
    for jwk in jwks.get("keys", []):
        # Only Ed25519 public keys can verify an EdDSA token. Skipping the rest
        # means a symmetric or RSA key published under the same kid is never used.
        if not isinstance(jwk, dict) or jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519":
            continue
        kid = jwk.get("kid")
        if not isinstance(kid, str):
            continue
        try:
            keys[kid] = jwt.PyJWK(jwk, algorithm=ALGORITHM)
        except jwt.PyJWTError:
            logger.warning("Skipping a JWKS key that could not be parsed (kid %s)", kid)
    return keys


class JwksCache:
    """Holds the signing keys and refetches them when needed, within bounds.

    The first token loads the keys. If that fails, requests fail fast for
    `failure_backoff` seconds before the next attempt. Once loaded, the keys
    are refetched when a token names an unknown kid (a rotated key) or when
    they are older than `max_age` (so a key that is no longer published stops
    working). Those refetches happen at most once per `min_refetch_interval`,
    so tokens with made-up key ids can't flood the auth server. If a refresh
    fails, the cached keys keep working until the next one succeeds.
    """

    def __init__(
        self,
        url: str,
        fetcher: JwksFetcher = fetch_jwks,
        min_refetch_interval: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
        max_age: float = JWKS_MAX_AGE,
        failure_backoff: float = JWKS_FAILURE_BACKOFF,
    ) -> None:
        self._url = url
        self._fetcher = fetcher
        self._min_refetch_interval = min_refetch_interval
        self._max_age = max_age
        self._failure_backoff = failure_backoff
        self._clock = clock
        self._keys: dict[str, jwt.PyJWK] = {}
        self._loaded_at: float | None = None
        self._load_failed_at: float | None = None
        self._last_refetch: float | None = None
        # Fetches are blocking and dependencies run in a thread pool, so one
        # lock makes concurrent requests share a fetch instead of each doing one.
        self._lock = threading.Lock()

    def get_key(self, kid: str) -> jwt.PyJWK:
        with self._lock:
            now = self._clock()
            if self._loaded_at is None:
                self._load(now)
            elif self._needs_refetch(kid, now):
                self._refetch(kid, now)
            key = self._keys.get(kid)
        if key is None:
            raise InvalidTokenError("unknown kid")
        return key

    def _load(self, now: float) -> None:
        failed_at = self._load_failed_at
        if failed_at is not None and now - failed_at < self._failure_backoff:
            raise JwksUnavailableError
        try:
            self._fetch(now)
        except JwksUnavailableError:
            self._load_failed_at = now
            raise

    def _needs_refetch(self, kid: str, now: float) -> bool:
        assert self._loaded_at is not None
        if self._last_refetch is not None and (
            now - self._last_refetch < self._min_refetch_interval
        ):
            return False
        return kid not in self._keys or now - self._loaded_at >= self._max_age

    def _refetch(self, kid: str, now: float) -> None:
        self._last_refetch = now
        try:
            self._fetch(now)
        except JwksUnavailableError:
            # Only a token that needs a key we don't have can't be checked.
            if kid not in self._keys:
                raise

    def _fetch(self, now: float) -> None:
        try:
            jwks = self._fetcher(self._url)
        except Exception as error:
            logger.warning("Could not fetch the JWKS from %s: %s", self._url, type(error).__name__)
            raise JwksUnavailableError from error
        self._keys = _ed25519_keys(jwks)
        self._loaded_at = now


def verify_token(token: str, cache: JwksCache, settings: AuthSettings) -> dict[str, Any]:
    """Return the token's claims, or raise InvalidTokenError or JwksUnavailableError."""
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as error:
        raise InvalidTokenError("malformed") from error

    # Checked before any key lookup so a forged header can't trigger a refetch.
    # jwt.decode below enforces the algorithm again regardless.
    kid = header.get("kid")
    if header.get("alg") != ALGORITHM or not isinstance(kid, str):
        raise InvalidTokenError("bad header")

    key = cache.get_key(kid)
    try:
        claims: dict[str, Any] = jwt.decode(
            token,
            key.key,
            algorithms=[ALGORITHM],
            audience=settings.audience,
            issuer=settings.issuer,
            leeway=settings.leeway,
            options={"require": REQUIRED_CLAIMS},
        )
    except jwt.PyJWTError as error:
        raise InvalidTokenError("rejected") from error

    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise InvalidTokenError("no subject")
    return claims


_jwks_cache = JwksCache(
    auth_settings.jwks_url, min_refetch_interval=auth_settings.min_refetch_interval
)


def get_jwks_cache() -> JwksCache:
    """The app's JWKS cache. Tests override this dependency with a fake endpoint."""
    return _jwks_cache


def get_auth_settings() -> AuthSettings:
    return auth_settings


_bearer = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=INVALID_TOKEN_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_token_claims(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    cache: Annotated[JwksCache, Depends(get_jwks_cache)],
    settings: Annotated[AuthSettings, Depends(get_auth_settings)],
) -> dict[str, Any]:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized()
    try:
        return verify_token(credentials.credentials, cache, settings)
    except InvalidTokenError as error:
        # Never log the token itself.
        raise _unauthorized() from error
    except JwksUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=UNAVAILABLE_DETAIL
        ) from error


def get_current_user(
    claims: Annotated[dict[str, Any], Depends(get_token_claims)],
    session: SessionDep,
) -> User:
    try:
        return user_for_claims(session, claims)
    except MissingEmailError as error:
        raise _unauthorized() from error
    except EmailLinkedElsewhereError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This email belongs to another account. Sign in with that account.",
        ) from error
    except UnverifiedEmailError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists. Sign in with Google to link it.",
        ) from error


def get_current_user_id(user: Annotated[User, Depends(get_current_user)]) -> int:
    """The signed-in user's backend id, as the existing routers expect."""
    assert user.id is not None
    return user.id
