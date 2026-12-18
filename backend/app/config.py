import os
from collections.abc import Mapping
from dataclasses import dataclass

import boto3

AWS_REGION = os.getenv("AWS_REGION", "us-east-1")
BUCKET_NAME = os.getenv("BUCKET_NAME", "my-app-bucket")

s3_client = boto3.client(
    "s3",
    region_name=AWS_REGION,
)


@dataclass(frozen=True)
class AuthSettings:
    """How FastAPI checks the JWTs that Better Auth issues (its jwt plugin)."""

    jwks_url: str
    issuer: str
    audience: str
    # Seconds of clock skew allowed on exp, iat and nbf.
    leeway: float = 30.0
    # A token with an unknown key id refetches the JWKS at most this often.
    min_refetch_interval: float = 60.0


def load_auth_settings(env: Mapping[str, str]) -> AuthSettings:
    # The frontend's jwt plugin uses BETTER_AUTH_URL as the issuer and serves
    # the keys under it, so one variable is enough for the usual setup. The
    # frontend drops trailing slashes from BETTER_AUTH_URL before signing iss,
    # so do the same here; the issuer check itself is an exact match.
    better_auth_url = env.get("BETTER_AUTH_URL", "").strip().rstrip("/") or "http://localhost:3000"
    return AuthSettings(
        jwks_url=env.get("AUTH_JWKS_URL", f"{better_auth_url}/api/auth/jwks"),
        issuer=env.get("AUTH_ISSUER", better_auth_url),
        audience=env.get("AUTH_AUDIENCE", "quire-api"),
    )


auth_settings = load_auth_settings(os.environ)


def api_docs_urls(env: Mapping[str, str]) -> dict[str, str | None]:
    """Where FastAPI serves Swagger UI, ReDoc and the OpenAPI schema.

    Only when APP_ENV is "development". Anything else, unset included, turns all
    three off, so a deploy that forgets the variable doesn't publish the API's map.
    """
    if env.get("APP_ENV", "").strip().lower() == "development":
        return {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}
