"""A fake Voyage AI embeddings endpoint, served through httpx.MockTransport (no network)."""

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

import httpx

PROVIDER_SECRET = "sensitive-from-provider"


def vector_for(text_: str) -> list[float]:
    """A deterministic, nonzero 1024-float vector that differs per text."""
    first = (int(hashlib.sha256(text_.encode()).hexdigest()[:6], 16) % 997 + 1) / 1000
    return [first] + [0.5] * 1023


@dataclass
class FakeVoyage:
    """Records each embeddings request; answers with vectors or a planned failure."""

    requests: list[dict[str, Any]] = field(default_factory=list)
    # Request number (from 1) -> HTTP status to answer instead.
    failures: dict[int, int] = field(default_factory=dict)
    fail_all: int | None = None
    on_request: Any = None
    # When set, every query (input_type "query") is answered with this vector.
    query_vector: list[float] | None = None

    def serve(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append(body)
        if self.on_request is not None:
            self.on_request(len(self.requests))
        status = self.fail_all or self.failures.get(len(self.requests))
        if status:
            return httpx.Response(status, text=PROVIDER_SECRET)
        query_vector = self.query_vector if body.get("input_type") == "query" else None
        return httpx.Response(
            200,
            json={
                "model": body["model"],
                "data": [
                    {"index": i, "embedding": query_vector or vector_for(t)}
                    for i, t in enumerate(body["input"])
                ],
            },
        )

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.serve)

    @property
    def sent_texts(self) -> list[str]:
        return [t for body in self.requests for t in body["input"]]

    @property
    def input_types(self) -> list[str]:
        return [body.get("input_type") for body in self.requests]
