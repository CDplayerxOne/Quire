from app.auth import JwksCache, verify_token
from app.config import load_auth_settings

from .auth_helpers import SigningKey


def test_defaults_follow_better_auth_url() -> None:
    settings = load_auth_settings({})

    assert settings.issuer == "http://localhost:3000"
    assert settings.jwks_url == "http://localhost:3000/api/auth/jwks"
    assert settings.audience == "quire-api"


def test_issuer_and_jwks_url_come_from_better_auth_url() -> None:
    settings = load_auth_settings({"BETTER_AUTH_URL": "https://quire.example"})

    assert settings.issuer == "https://quire.example"
    assert settings.jwks_url == "https://quire.example/api/auth/jwks"


def test_explicit_values_override_the_defaults() -> None:
    settings = load_auth_settings(
        {
            "BETTER_AUTH_URL": "https://quire.example",
            "AUTH_ISSUER": "https://issuer.example",
            "AUTH_JWKS_URL": "https://keys.example/jwks",
            "AUTH_AUDIENCE": "other-api",
        }
    )

    assert settings.issuer == "https://issuer.example"
    assert settings.jwks_url == "https://keys.example/jwks"
    assert settings.audience == "other-api"


def test_issuer_drops_a_trailing_slash_like_the_frontend() -> None:
    # The frontend strips trailing slashes from BETTER_AUTH_URL before using it
    # as the jwt plugin's issuer, so a slash there must not make every token
    # fail the issuer check.
    settings = load_auth_settings({"BETTER_AUTH_URL": " https://quire.example/ "})
    key = SigningKey(kid="key-1")
    cache = JwksCache(settings.jwks_url, fetcher=lambda url: {"keys": [key.jwk]})

    claims = verify_token(key.token(iss="https://quire.example"), cache, settings)

    assert claims["iss"] == "https://quire.example"
    assert settings.issuer == "https://quire.example"
    assert settings.jwks_url == "https://quire.example/api/auth/jwks"


def test_empty_better_auth_url_uses_the_default() -> None:
    settings = load_auth_settings({"BETTER_AUTH_URL": ""})

    assert settings.issuer == "http://localhost:3000"
    assert settings.jwks_url == "http://localhost:3000/api/auth/jwks"
