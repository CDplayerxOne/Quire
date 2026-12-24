"""The request that builds a new doc from a brief and picked sources (SPEC §6).

Its own module because it uses Compose's prompt limits, and schemas.compose
already imports schemas.docs.
"""

import uuid
from typing import Self

from pydantic import Field, model_validator

from .compose import MAX_SOURCES, Prompt
from .docs import Title, _Strict


class DocBuildRequest(_Strict):
    """What the doc should cover, an optional title, and the sources Claude may use.

    The brief has Compose's limits (1 to 4,000 characters after trimming, no
    NUL). Without a title, the doc takes its first heading.
    """

    brief: Prompt
    title: Title | None = None
    source_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_SOURCES)

    @model_validator(mode="after")
    def _each_source_once(self) -> Self:
        if len(set(self.source_ids)) != len(self.source_ids):
            raise ValueError("Pick each source once.")
        return self
