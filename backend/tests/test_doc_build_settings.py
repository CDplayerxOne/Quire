"""The doc build's model settings (app/claude_models.py)."""

from app import claude_models


def test_doc_build_uses_opus_at_medium_effort_with_room_for_a_long_doc() -> None:
    assert claude_models.DOC_BUILD == claude_models.ModelSettings(
        model=claude_models.OPUS, max_tokens=64000, effort="medium"
    )


def test_doc_build_has_its_own_step_timeout() -> None:
    assert claude_models.DOC_BUILD_TIMEOUT == 120.0
