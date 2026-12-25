"""Compose's requests, the changes it proposes, and how they're read (SPEC §3).

A proposed change is one of three kinds. Each is stored as the payload below,
validated before it's saved and again when it's applied:

- edit_text: replace the anchored range of a text block with `markdown`,
  adding `sources` (the Stacks chunks the new text draws on) to the block's;
- insert_block: add a text block after `after_block_id` (None is the top);
- delete_block: remove a block.

Accepting one applies it to the doc as it is then, and records it in the
doc's history. Rejecting one leaves the doc alone.
"""

import uuid
from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from .anchors import TextAnchor
from .docs import MAX_MARKDOWN, BlockSources, DocRead, Text, TextBlock, _no_nul, _Strict

MAX_PROMPT = 4_000
MAX_SOURCES = 20
MAX_SUMMARY = 200

Prompt = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_PROMPT),
    AfterValidator(_no_nul),
]
Summary = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_SUMMARY),
    AfterValidator(_no_nul),
]


class ComposeRequest(_Strict):
    """One prompt to Compose, with the Stacks sources it may use.

    Compose reads the sources picked here (none is fine), plus what Stacks
    search finds for the prompt. `session_id` adds the changes to an earlier session of the same doc.
    """

    prompt: Prompt
    source_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_SOURCES)
    session_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def _each_source_once(self) -> Self:
        if len(set(self.source_ids)) != len(self.source_ids):
            raise ValueError("Pick each source once.")
        return self


class EditText(_Strict):
    kind: Literal["edit_text"] = "edit_text"
    anchor: TextAnchor
    # Replaces anchor.quote; empty removes it.
    markdown: Text = Field(max_length=MAX_MARKDOWN)
    # Left out when empty, so changes without sources read as before.
    sources: BlockSources = Field(default_factory=list, exclude_if=lambda value: not value)


class InsertBlock(_Strict):
    kind: Literal["insert_block"] = "insert_block"
    after_block_id: uuid.UUID | None
    block: TextBlock


class DeleteBlock(_Strict):
    kind: Literal["delete_block"] = "delete_block"
    block_id: uuid.UUID


ChangePayload = Annotated[EditText | InsertBlock | DeleteBlock, Field(discriminator="kind")]


class ComposeSessionRead(BaseModel):
    id: uuid.UUID
    doc_id: uuid.UUID
    created_at: datetime
    updated_at: datetime


class ProposedChangeRead(BaseModel):
    id: uuid.UUID
    session_id: uuid.UUID
    doc_id: uuid.UUID
    position: int
    kind: Literal["edit_text", "insert_block", "delete_block"]
    change: ChangePayload
    summary: str
    prompt: str
    status: Literal["proposed", "accepted", "rejected"]
    # The doc revision Compose read when it proposed this.
    base_revision: int
    created_at: datetime
    decided_at: datetime | None


class ComposeResponse(BaseModel):
    session: ComposeSessionRead
    # Claude's note to the user about what it proposed. Model text: show it as text.
    message: str
    changes: list[ProposedChangeRead]


class ComposeSessionDetail(BaseModel):
    session: ComposeSessionRead
    changes: list[ProposedChangeRead]


class AcceptChange(_Strict):
    """The doc revision the client last saw. Accepting on any other is refused."""

    revision: int = Field(ge=1, strict=True)


class AcceptResponse(BaseModel):
    doc: DocRead
    change: ProposedChangeRead
