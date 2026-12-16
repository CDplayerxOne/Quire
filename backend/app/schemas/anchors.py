"""Where a thread, citation or diff points inside a text block (SPEC §2, §10).

An anchor stores the quoted text and its offsets, plus a little text on either
side to tell repeats of the quote apart. After the block is edited, the anchor
is found again from these (`app/services/anchors.py`); when it can't be, its
owner (a thread, later) is orphaned. Orphaned is the owner's state, so it isn't
a field here.

Offsets count Unicode code points into the block's markdown source, the way
Python indexes `str`. Browsers count UTF-16 units, so they must convert.
"""

import uuid
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from app.schemas.docs import Text

MAX_QUOTE = 5_000
CONTEXT_LENGTH = 32


class TextAnchor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: uuid.UUID
    # Strict, so "4", 4.0 and true aren't quietly read as offsets.
    start: StrictInt = Field(ge=0)
    end: StrictInt
    quote: Text = Field(min_length=1, max_length=MAX_QUOTE)
    prefix: Text = Field(default="", max_length=CONTEXT_LENGTH)
    suffix: Text = Field(default="", max_length=CONTEXT_LENGTH)

    @model_validator(mode="after")
    def _range_matches_quote(self) -> Self:
        if self.end <= self.start:
            raise ValueError("end must be after start.")
        if self.end - self.start != len(self.quote):
            raise ValueError("end - start must equal the quote's length in code points.")
        if not self.quote.strip():
            raise ValueError("The quote can't be only whitespace.")
        return self
