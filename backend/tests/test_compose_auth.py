"""Every Compose endpoint needs sign-in. These fail before the database is used."""

import uuid

import pytest
from fastapi.testclient import TestClient

DOC = uuid.uuid4()
SESSION = uuid.uuid4()
CHANGE = uuid.uuid4()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", f"/docs/{DOC}/compose", {"prompt": "Shorten the intro."}),
        ("POST", f"/docs/{DOC}/compose/stream", {"prompt": "Shorten the intro."}),
        ("GET", f"/compose/sessions/{SESSION}", None),
        ("POST", f"/compose/changes/{CHANGE}/accept", {"revision": 1}),
        ("POST", f"/compose/changes/{CHANGE}/reject", None),
        ("GET", f"/docs/{DOC}/history", None),
    ],
)
def test_compose_endpoints_need_sign_in(
    client: TestClient, method: str, path: str, body: dict[str, object] | None
) -> None:
    response = client.request(method, path, json=body)

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
