"""Ask's requests and answers (SPEC §3: Ask threads are read-only).

A thread is temporary and stored nowhere, so the client sends the earlier
turns back with each question. An answer is plain prose split into segments,
each pointing at the citations that back it. A citation names whole Stacks
chunks, the unit staleness checks by hash (SPEC §10).
"""

import uuid
from typing import Annotated, Self

from pydantic import AfterValidator, BaseModel, Field, model_validator

from .compose import MAX_SOURCES, Prompt
from .docs import Text, _Strict

MAX_QUOTE = 5_000
MAX_ANSWER = 20_000
MAX_HISTORY = 10


def _not_only_whitespace(value: str) -> str:
    if not value.strip():
        raise ValueError("Select some text, not only spaces.")
    return value


def _answer_has_text(value: str) -> str:
    # Claude rejects a text block that's only whitespace, so catch it here as a 422.
    if not value.strip():
        raise ValueError("An earlier answer is empty. Close the thread and ask again.")
    return value


# Kept as shown, not stripped: it's the reader's selection.
Quote = Annotated[
    Text, Field(min_length=1, max_length=MAX_QUOTE), AfterValidator(_not_only_whitespace)
]


class AskQuote(_Strict):
    """Text the reader selected, and the text block it's in.

    It's the rendered text, not the block's markdown source, so it isn't an
    anchor: a temporary thread needs no stored anchor.
    """

    block_id: uuid.UUID
    text: Quote


class AskTurn(_Strict):
    """An earlier question in the thread and the answer it got, as plain text."""

    question: Prompt
    answer: Annotated[
        Text, Field(min_length=1, max_length=MAX_ANSWER), AfterValidator(_answer_has_text)
    ]


class AskRequest(_Strict):
    """One question about a doc, with the sources Ask may read (none is fine).

    `quote` belongs to the thread's first question: with `history`, that's
    history[0].
    """

    question: Prompt
    quote: AskQuote | None = None
    source_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_SOURCES)
    history: list[AskTurn] = Field(default_factory=list, max_length=MAX_HISTORY)

    @model_validator(mode="after")
    def _each_source_once(self) -> Self:
        if len(set(self.source_ids)) != len(self.source_ids):
            raise ValueError("Pick each source once.")
        return self


class AskCitation(BaseModel):
    source_id: uuid.UUID
    source_title: str
    # The chunks cited, in order. A chunk the source no longer has means the
    # passage changed after it was cited.
    chunk_ids: list[uuid.UUID]
    # Code points into the source's text when it was cited.
    start: int
    end: int
    # Our own copy of the passage (cut if long), never the model's.
    excerpt: str


class AskSegment(BaseModel):
    # Model text: show it as text.
    text: str
    # Indexes into AskAnswer.citations.
    citations: list[int]


class AskAnswer(BaseModel):
    segments: list[AskSegment]
    citations: list[AskCitation]
    # The model that wrote the answer (a server-side fallback may have).
    model: str


MAX_PROMOTE_CITATIONS = 50
MAX_PROMOTE_CHUNKS = 20


def _promoted_answer_has_text(value: str) -> str:
    if not value.strip():
        raise ValueError("This answer is empty. Ask again, then promote the new answer.")
    return value


class PromoteCitation(_Strict):
    """A source the answer cites, and which of its chunks."""

    source_id: uuid.UUID
    chunk_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_PROMOTE_CHUNKS)


class PromoteRequest(_Strict):
    """An Ask answer to put into the doc as a proposed change.

    The client sends the answer as it was shown: its segments joined, and its
    citations. Citations are checked against Stacks; the text isn't, so it's
    quoted as the user's own, never trusted as markdown.
    """

    question: Prompt
    answer: Annotated[
        Text,
        Field(min_length=1, max_length=MAX_ANSWER),
        AfterValidator(_promoted_answer_has_text),
    ]
    citations: list[PromoteCitation] = Field(default_factory=list, max_length=MAX_PROMOTE_CITATIONS)
    # The block the thread was about; None puts the answer at the top.
    after_block_id: uuid.UUID | None = None
    # The model that wrote the answer, as AskAnswer.model gave it.
    model: str = Field(pattern=r"^claude-[a-z0-9-]{1,57}$")
