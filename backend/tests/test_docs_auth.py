"""Every docs endpoint needs sign-in. These fail before the database is used."""

import uuid

import pytest
from fastapi.testclient import TestClient

WORKSPACE = uuid.uuid4()
DOC = uuid.uuid4()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", f"/workspaces/{WORKSPACE}/docs", None),
        ("POST", f"/workspaces/{WORKSPACE}/docs", {"title": "Notes"}),
        ("GET", f"/docs/{DOC}", None),
        ("PATCH", f"/docs/{DOC}", {"title": "Notes"}),
        ("DELETE", f"/docs/{DOC}", None),
        ("POST", f"/workspaces/{WORKSPACE}/docs/build/stream", {"brief": "Rivers"}),
    ],
)
def test_docs_endpoints_need_sign_in(
    client: TestClient, method: str, path: str, body: dict[str, str] | None
) -> None:
    response = client.request(method, path, json=body)

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
