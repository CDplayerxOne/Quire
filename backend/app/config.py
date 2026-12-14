import os
from collections.abc import Mapping
from dataclasses import dataclass

import boto3
from clerk_backend_api import Clerk
from google import genai

AWS_REGION = os.getenv("AWS_REGION", "us-east-1")
BUCKET_NAME = os.getenv("BUCKET_NAME", "my-app-bucket")
CLERK_SIGNING_SECRET = os.environ.get("CLERK_SIGNING_SECRET")

s3_client = boto3.client(
    "s3",
    region_name=AWS_REGION,
)


clerk = Clerk(bearer_auth=os.getenv("CLERK_SECRET_KEY"))

client = genai.Client(api_key=os.getenv("GENAI_API_KEY"))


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
    # the keys under it, so one variable is enough for the usual setup.
    base_url = env.get("BETTER_AUTH_URL", "http://localhost:3000").rstrip("/")
    return AuthSettings(
        jwks_url=env.get("AUTH_JWKS_URL", f"{base_url}/api/auth/jwks"),
        issuer=env.get("AUTH_ISSUER", base_url),
        audience=env.get("AUTH_AUDIENCE", "quire-api"),
    )


auth_settings = load_auth_settings(os.environ)
