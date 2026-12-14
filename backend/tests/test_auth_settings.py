from app.config import load_auth_settings


def test_defaults_follow_better_auth_url() -> None:
    settings = load_auth_settings({})

    assert settings.issuer == "http://localhost:3000"
    assert settings.jwks_url == "http://localhost:3000/api/auth/jwks"
    assert settings.audience == "quire-api"


def test_issuer_and_jwks_url_come_from_better_auth_url() -> None:
    settings = load_auth_settings({"BETTER_AUTH_URL": "https://quire.example/"})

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
