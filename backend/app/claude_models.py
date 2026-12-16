"""The Claude models Quire uses. Model ids are written here and nowhere else.

Everything else imports these names, so moving a feature to another model is a
one-line change. Ids are the exact strings the Claude API takes, with no date
suffix.
"""

from dataclasses import dataclass

OPUS = "claude-opus-5-5"
SONNET = "claude-sonnet-5-5"
HAIKU = "claude-haiku-5-5"


@dataclass(frozen=True)
class ModelSettings:
    """Which model a feature calls, and how much it may write per request."""

    model: str
    max_tokens: int


# Per-feature settings (chat replies, chat titles, Compose, Ask) are added here
# as each feature moves to Claude, for example
# CHAT_REPLY = ModelSettings(model=OPUS, max_tokens=...).
