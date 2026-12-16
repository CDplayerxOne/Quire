"""Every API key endpoint needs sign-in. These fail before the database is used."""

import pytest
from fastapi.testclient import TestClient

PATH = "/me/api-keys/anthropic"
KEY = "sk-ant-api03-not-a-real-key-0123456789abcdef"


@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE"])
def test_needs_sign_in(client: TestClient, method: str) -> None:
    response = client.request(method, PATH, json={"api_key": KEY} if method == "PUT" else None)

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert KEY not in response.text
