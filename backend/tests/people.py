"""A signed-in user for integration tests that talk to the HTTP API."""

from dataclasses import dataclass
from typing import Any

import httpx
from fastapi.testclient import TestClient


@dataclass
class Person:
    """A signed-in user, talking to the API with their own token."""

    client: TestClient
    token: str

    def request(self, method: str, path: str, json: Any = None) -> httpx.Response:
        return self.client.request(
            method, path, json=json, headers={"Authorization": f"Bearer {self.token}"}
        )

    def workspace(self, name: str = "Research") -> str:
        response = self.request("POST", "/workspaces", {"name": name})
        assert response.status_code == 200, response.text
        return str(response.json()["public_id"])

    def create_doc(self, workspace: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        response = self.request("POST", f"/workspaces/{workspace}/docs", body or {"title": "Notes"})
        assert response.status_code == 201, response.text
        return dict(response.json())
