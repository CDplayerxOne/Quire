"""Signing keys and tokens shaped like the ones Better Auth's jwt plugin issues."""

import base64
import hashlib
import hmac
import json
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.config import AuthSettings

ISSUER = "http://localhost:3000"
AUDIENCE = "quire-api"
JWKS_URL = "http://localhost:3000/api/auth/jwks"

SETTINGS = AuthSettings(jwks_url=JWKS_URL, issuer=ISSUER, audience=AUDIENCE)


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@dataclass
class SigningKey:
    kid: str
    private_key: Ed25519PrivateKey = field(default_factory=Ed25519PrivateKey.generate)

    @property
    def public_bytes(self) -> bytes:
        return self.private_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)

    @property
    def jwk(self) -> dict[str, str]:
        return {
            "kty": "OKP",
            "crv": "Ed25519",
            "alg": "EdDSA",
            "kid": self.kid,
            "x": _b64url(self.public_bytes),
        }

    def token(self, **overrides: Any) -> str:
        """A token Better Auth would issue, with any claim replaced or (None) removed."""
        now = int(time.time())
        claims: dict[str, Any] = {
            "sub": "ba-user-1",
            "email": "ada@example.com",
            "emailVerified": True,
            "name": "Ada Lovelace",
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": now,
            "exp": now + 15 * 60,
        }
        claims.update(overrides)
        claims = {key: value for key, value in claims.items() if value is not None}
        return jwt.encode(claims, self.private_key, algorithm="EdDSA", headers={"kid": self.kid})


def unsigned_token(header: dict[str, Any], claims: dict[str, Any]) -> str:
    parts = [json.dumps(header).encode(), json.dumps(claims).encode()]
    return ".".join([*(_b64url(part) for part in parts), ""])


def hs256_token(header: dict[str, Any], claims: dict[str, Any], secret: bytes) -> str:
    """Signed by hand, because PyJWT refuses to use key material as an HMAC secret."""
    signing_input = unsigned_token(header, claims).rstrip(".")
    signature = hmac.new(secret, signing_input.encode(), hashlib.sha256).digest()
    return f"{signing_input}.{_b64url(signature)}"


@dataclass
class FakeJwksEndpoint:
    """Stands in for Better Auth's JWKS URL and counts how often it is fetched."""

    keys: list[SigningKey]
    error: Exception | None = None
    calls: int = 0

    def __call__(self, url: str) -> dict[str, Any]:
        assert url == JWKS_URL
        self.calls += 1
        if self.error is not None:
            raise self.error
        return {"keys": [key.jwk for key in self.keys]}


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


Fetcher = Callable[[str], dict[str, Any]]
