"""Stack chunk and query embeddings (Voyage AI)."""

import math
import os
from typing import Literal

import httpx

from ..claude_models import STACKS_EMBEDDING_DIMENSIONS as DIMENSIONS
from ..claude_models import STACKS_EMBEDDING_MODEL as MODEL
from .stacks_chunks import MAX_CHUNK_CHARS

MAX_BATCH = 32
# Every chunk fits; a longer text is refused rather than truncated.
MAX_TEXT_LENGTH = MAX_CHUNK_CHARS


class EmbeddingError(RuntimeError):
    """Safe to display: never include the source text, provider body or API key."""


class EmbeddingsNotConfigured(EmbeddingError):
    """This server has no usable VOYAGE_API_KEY; nothing was sent."""


def embed(
    texts: list[str],
    *,
    input_type: Literal["query", "document"],
    transport: httpx.BaseTransport | None = None,
    timeout: float = 30.0,
) -> list[list[float]]:
    """Embed one bounded batch. Return vectors in the same order or raise, never partial results."""
    if input_type not in ("document", "query"):
        raise ValueError("Use document or query for input_type.")
    if not isinstance(texts, list) or not 1 <= len(texts) <= MAX_BATCH:
        raise ValueError("Supply between 1 and 32 texts.")
    if any(
        not isinstance(t, str)
        or not t.strip()
        or len(t) > MAX_TEXT_LENGTH
        or any(0xD800 <= ord(c) <= 0xDFFF for c in t)
        for t in texts
    ):
        raise ValueError("Each text must contain valid Unicode and 1–2000 nonblank characters.")
    key = os.getenv("VOYAGE_API_KEY", "")
    if not key or not all("!" <= c <= "~" for c in key):
        raise EmbeddingsNotConfigured("Set a valid VOYAGE_API_KEY for Stacks embeddings.")

    try:
        with httpx.Client(transport=transport, timeout=httpx.Timeout(timeout, connect=5)) as client:
            response = client.post(
                "https://api.voyageai.com/v1/embeddings",
                headers={"Authorization": f"Bearer {key}"},
                json={
                    "model": MODEL,
                    "input": texts,
                    "input_type": input_type,
                    "output_dimension": DIMENSIONS,
                    "output_dtype": "float",
                    "truncation": False,
                },
            )
    except httpx.HTTPError:
        raise EmbeddingError("Voyage embedding request failed.") from None
    if response.status_code != 200:
        raise EmbeddingError(f"Voyage embedding request failed (HTTP {response.status_code}).")

    try:
        payload = response.json()
        if not isinstance(payload, dict) or payload.get("model") != MODEL:
            raise ValueError
        rows = payload["data"]
        if not isinstance(rows, list) or len(rows) != len(texts):
            raise ValueError
        ordered: dict[int, list[float]] = {}
        for row in rows:
            index = row["index"]
            if type(index) is not int or not 0 <= index < len(texts) or index in ordered:
                raise ValueError
            values = row["embedding"]
            if not isinstance(values, list) or len(values) != DIMENSIONS:
                raise ValueError
            if not all(type(v) in (int, float) and math.isfinite(v) for v in values) or not any(
                values
            ):
                raise ValueError
            ordered[index] = [float(v) for v in values]
        return [ordered[i] for i in range(len(texts))]
    except (TypeError, ValueError, KeyError, OverflowError, RecursionError):
        raise EmbeddingError("Voyage returned an invalid response.") from None
