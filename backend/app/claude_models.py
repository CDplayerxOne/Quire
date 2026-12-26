"""The AI models Quire uses: Claude, and Voyage AI for Stacks embeddings.

Model ids are written here and nowhere else. Everything else imports these
names, so moving a feature to another model is a one-line change. Claude ids
are the exact strings the Claude API takes, with no date suffix.
"""

from dataclasses import dataclass
from typing import Literal

Effort = Literal["low", "medium", "high", "xhigh", "max"]

OPUS = "claude-opus-5-6"
SONNET = "claude-sonnet-5-5"
HAIKU = "claude-haiku-5-5"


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

# The doc build: writes a new doc, section by section, from a brief and the
# sources the user picked. Streamed plain markdown, so a long doc doesn't hit
# request timeouts; 64,000 tokens covers its thinking and a long doc.
DOC_BUILD = ModelSettings(model=OPUS, max_tokens=64000, effort="medium")
# Seconds the SDK waits on each step of a build call, as for Compose.
DOC_BUILD_TIMEOUT = 120.0

# Compose: proposes changes to the open doc from the sources the user picked.
# Streamed, so a long proposal doesn't hit request timeouts. Effort medium is
# the model's default, set explicitly; raising it costs users more per prompt.
COMPOSE = ModelSettings(model=OPUS, max_tokens=64000, effort="medium")
# Seconds the SDK waits on each step of a Compose call (the SDK default is ten
# minutes): connecting, or a gap between streamed events. A call that keeps
# streaming can run longer than this in total.
COMPOSE_TIMEOUT = 120.0

# Ask: answers questions about the open doc in a margin thread, citing the
# sources the user picked. Opus at medium effort, as for Compose, so both AIs
# reason alike; an answer is short prose, so 16,000 tokens leaves room for
# thinking without letting a runaway reply cost much.
ASK = ModelSettings(model=OPUS, max_tokens=16000, effort="medium")
# Seconds the SDK waits on each step of an Ask call (connecting, or a gap
# between streamed events), as COMPOSE_TIMEOUT does for Compose.
ASK_TIMEOUT = 120.0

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
