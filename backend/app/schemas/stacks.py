"""The shape of Stacks sources and their chunks at the API boundary (SPEC §2, Stacks).

A source's text is normalized here (see normalize_source_text), so what's
stored, hashed and chunked is what the limits were checked against.
"""

import uuid
from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, model_validator

from ..services.stacks_chunks import normalize_source_text
from .docs import Title, _no_nul

MAX_SOURCE_TEXT = 500_000


def _source_text(value: str) -> str:
    _no_nul(value)
    value = normalize_source_text(value)
    if not value.strip():
        raise ValueError("The text is empty. Paste some text and try again.")
    if len(value) > MAX_SOURCE_TEXT:
        raise ValueError(
            f"The text is longer than {MAX_SOURCE_TEXT:,} characters. Split it into"
            " smaller sources and try again."
        )
    return value


SourceText = Annotated[str, AfterValidator(_source_text)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StacksSourceCreate(_Strict):
    kind: Literal["text"]
    title: Title
    text: SourceText


class StacksSourceUpdate(_Strict):
    """Replaces the title, the text, or both. Changed text is chunked again."""

    title: Title | None = None
    text: SourceText | None = None

    @model_validator(mode="after")
    def _changes_something(self) -> Self:
        for name in ("title", "text"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} can't be null. Leave it out to keep it.")
        if self.title is None and self.text is None:
            raise ValueError("Send a title or text to change.")
        return self


class StacksChunkRead(BaseModel):
    """Where a chunk sits in its source's text. Its text is `text[start:end]`."""

    id: uuid.UUID
    position: int
    start: int
    end: int
    content_hash: str


class StacksSourceSummary(BaseModel):
    """A source without its text, for lists."""

    id: uuid.UUID
    kind: str
    title: str
    content_hash: str
    chunk_count: int
    created_at: datetime
    updated_at: datetime
    # Whether its chunks are embedded for search (app/services/stacks_index.py).
    # index_error is fixed copy to show when it's failed.
    index_status: Literal["pending", "indexed", "failed"]
    index_error: str | None
    indexed_at: datetime | None


class StacksSourceRead(StacksSourceSummary):
    workspace_id: uuid.UUID
    text: str
    chunks: list[StacksChunkRead]


class StacksUploadRequest(_Strict):
    content_type: Literal["application/pdf"]


class StacksUploadTicket(BaseModel):
    upload_id: uuid.UUID
    url: str
    fields: dict[str, str]
    expires_in_seconds: int
    max_bytes: int


class CompletePdfUpload(_Strict):
    title: Title
