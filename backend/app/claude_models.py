"""The AI models Quire uses: Claude, and Voyage AI for Stacks embeddings.

Model ids are written here and nowhere else. Everything else imports these
names, so moving a feature to another model is a one-line change. Claude ids
are the exact strings the Claude API takes, with no date suffix.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal

Effort = Literal["low", "medium", "high", "xhigh", "max"]

OPUS = "claude-opus-5-6"
SONNET = "claude-sonnet-5-5"
HAIKU = "claude-haiku-5-5"

# Opus 5.6 needs Anthropic to keep requests for 30 days, so Claude refuses every
# Opus 5.6 request from an organization or workspace under zero data retention.
# When it does, the request is sent once more on the model here, which has no
# such requirement (app/services/claude_retention.py). Opus 5.5 will be retired
# at some point; then this needs a new fallback, or the refusal its own message.
OPUS_5_5 = "claude-opus-5-5"
RETENTION_FALLBACKS: Mapping[str, str] = MappingProxyType({OPUS: OPUS_5_5})


@dataclass(frozen=True)
class ModelSettings:
    """Which model a feature calls, how much it may write and how hard it thinks.

    max_tokens covers the model's thinking as well as the reply. Effort is the
    only control for thinking on the current models (thinking is always on), so
    it is set explicitly rather than left to each model's default.
    """

    model: str
    max_tokens: int
    effort: Effort = "medium"


# Per-feature settings. Compose and Ask are added here as they move to Claude.

# Compose: proposes changes to the open doc from the sources the user picked.
# Streamed, so a long proposal doesn't hit request timeouts. Effort medium is
# the model's default, set explicitly; raising it costs users more per prompt.
COMPOSE = ModelSettings(model=OPUS, max_tokens=64000, effort="medium")
# Seconds the SDK waits on each step of a Compose call (the SDK default is ten
# minutes): connecting, or a gap between streamed events. A call that keeps
# streaming can run longer than this in total.
COMPOSE_TIMEOUT = 120.0

# Streamed chat replies: streaming leaves room for a long answer without
# hitting request timeouts.
CHAT_REPLY = ModelSettings(model=OPUS, max_tokens=64000, effort="medium")

# A short chat title, written in the background when a chat starts. Haiku is
# enough for a few words and costs users less (decided Dec 15). Haiku has no
# server-side fallbacks, which titles never use.
CHAT_TITLE = ModelSettings(model=HAIKU, max_tokens=2048, effort="low")


# Stacks embeddings (Voyage AI), for chunks and the queries that search them.
# Vectors are only comparable within one model and dimension, so changing either
# means embedding every stored chunk again.
STACKS_EMBEDDING_MODEL = "voyage-4-lite"
STACKS_EMBEDDING_DIMENSIONS = 1024
