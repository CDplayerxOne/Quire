"""Ask's model settings, kept in app/claude_models.py with the others."""

from app import claude_models


def test_ask_uses_opus_at_medium_effort() -> None:
    assert claude_models.ASK == claude_models.ModelSettings(
        model=claude_models.OPUS, max_tokens=16000, effort="medium"
    )


def test_ask_has_its_own_timeout() -> None:
    assert claude_models.ASK_TIMEOUT == 120.0
