"""Ask needs sign-in. This fails before the database is used."""

import uuid

from fastapi.testclient import TestClient


def test_ask_stream_needs_sign_in(client: TestClient) -> None:
    response = client.post(f"/docs/{uuid.uuid4()}/ask/stream", json={"question": "Why?"})

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


def test_ask_promote_needs_sign_in(client: TestClient) -> None:
    response = client.post(f"/docs/{uuid.uuid4()}/ask/promote", json={"question": "Why?"})

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
