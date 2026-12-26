"""The shape of a doc and its blocks at the API boundary (SPEC §2, Blocks).

Blocks keep their `id` across edits. Anchors (threads, citations, diffs) will
point at a block id plus a range of its markdown, so a block's id must never
change while it exists. Nothing stores anchors yet.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AfterValidator,
    AnyUrl,
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    StringConstraints,
    UrlConstraints,
    model_validator,
)

MAX_BLOCKS = 1_000
MAX_MARKDOWN = 200_000
MAX_TITLE = 200
MAX_SRC = 2_048

NUL_MESSAGE = "Text can't contain NUL characters (U+0000). Remove them and try again."


def _no_nul(value: str) -> str:
    # Postgres can't store U+0000 in text or JSONB columns.
    if "\x00" in value:
        raise ValueError(NUL_MESSAGE)
    return value


def _no_nul_in_json(value: JsonValue) -> None:
    if isinstance(value, str):
        _no_nul(value)
    elif isinstance(value, list):
        for item in value:
            _no_nul_in_json(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            _no_nul(key)
            _no_nul_in_json(item)


def _props_storable(props: dict[str, JsonValue]) -> dict[str, JsonValue]:
    _no_nul_in_json(props)
    return props


Text = Annotated[str, AfterValidator(_no_nul)]


class _Strict(BaseModel):
    # No NaN or Infinity anywhere, props included: JSON (and so JSONB) has neither.
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class TextBlock(_Strict):
    """One flowing chunk of markdown, not one paragraph."""

    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    type: Literal["text"]
    markdown: Text = Field(default="", max_length=MAX_MARKDOWN)


HttpsUrl = Annotated[
    AnyUrl, UrlConstraints(allowed_schemes=["https"], host_required=True, max_length=MAX_SRC)
]


class ImageBlock(_Strict):
    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    type: Literal["image"]
    # https only, so a doc can't carry javascript:, data: or mixed-content URLs.
    # Its shape will change when images can be uploaded to Stacks.
    src: HttpsUrl
    alt: Text = Field(default="", max_length=1_000)


class WidgetBlock(_Strict):
    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    type: Literal["widget"]
    # Names a prebuilt or custom widget. Never HTML: widgets run in a sandbox.
    widget: str = Field(pattern=r"^[a-z][a-z0-9-]*$", max_length=64)
    props: Annotated[dict[str, JsonValue], AfterValidator(_props_storable)] = Field(
        default_factory=dict
    )


Block = Annotated[TextBlock | ImageBlock | WidgetBlock, Field(discriminator="type")]


def _unique_ids(blocks: list[Any]) -> list[Any]:
    ids = [block.id for block in blocks]
    if len(set(ids)) != len(ids):
        raise ValueError("Each block needs its own id. Two blocks share one.")
    return blocks


Blocks = Annotated[list[Block], Field(max_length=MAX_BLOCKS), AfterValidator(_unique_ids)]
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TITLE),
    AfterValidator(_no_nul),
]


class DocCreate(_Strict):
    title: Title
    blocks: Blocks = Field(default_factory=list)


class DocUpdate(_Strict):
    """Replaces the title, the whole block list, or both.

    `revision` is the one the client last saw. When it's given and the doc has
    moved on, the update is refused instead of overwriting someone's change.
    """

    title: Title | None = None
    blocks: Blocks | None = None
    revision: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _changes_something(self) -> Self:
        for name in ("title", "blocks"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} can't be null. Leave it out to keep it.")
        if self.title is None and self.blocks is None:
            raise ValueError("Send a title or blocks to change.")
        return self


class DocSummary(BaseModel):
    """A doc without its blocks, for lists."""

    id: uuid.UUID
    title: str
    revision: int
    created_at: datetime
    updated_at: datetime


class DocRead(DocSummary):
    workspace_id: uuid.UUID
    blocks: list[Block]


class DocVersionRead(BaseModel):
    """One entry in a doc's history. `revision` is the doc's revision after the change."""

    id: uuid.UUID
    revision: int
    kind: Literal["compose"]
    # The Compose prompt that caused it. User text: show it as text.
    prompt: str
    summary: str
    created_at: datetime
