"""Every Stacks endpoint needs sign-in. These fail before the database is used."""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

WORKSPACE = uuid.uuid4()
SOURCE = uuid.uuid4()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", f"/workspaces/{WORKSPACE}/stacks", None),
        ("POST", f"/workspaces/{WORKSPACE}/stacks/uploads", {"content_type": "application/pdf"}),
        ("POST", f"/workspaces/{WORKSPACE}/stacks/uploads/{SOURCE}/complete", {"title": "Notes"}),
        (
            "POST",
            f"/workspaces/{WORKSPACE}/stacks",
            {"kind": "text", "title": "Notes", "text": "Some text."},
        ),
        ("GET", f"/stacks/{SOURCE}", None),
        ("PATCH", f"/stacks/{SOURCE}", {"title": "Notes"}),
        ("DELETE", f"/stacks/{SOURCE}", None),
        ("POST", f"/stacks/{SOURCE}/index", None),
    ],
)
def test_stacks_endpoints_need_sign_in(
    client: TestClient, method: str, path: str, body: dict[str, Any] | None
) -> None:
    response = client.request(method, path, json=body)

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
