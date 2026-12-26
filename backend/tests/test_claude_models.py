"""AI model ids are written in one module, so changing a model is a one-line edit."""

import re
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
MODEL_ID = re.compile(r"claude-(?:opus|sonnet|haiku|fable|mythos)-[0-9a-z-]+")
EMBEDDING_MODEL_ID = re.compile(r"voyage-[0-9a-z.-]+")


def test_model_ids_live_in_one_module() -> None:
    from app import claude_models

    assert claude_models.OPUS == "claude-opus-5-6"
    assert claude_models.SONNET == "claude-sonnet-5-5"
    assert claude_models.HAIKU == "claude-haiku-5-5"

    elsewhere = [
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if path.name != "claude_models.py" and MODEL_ID.search(path.read_text())
    ]
    assert elsewhere == []


def test_compose_uses_opus_at_medium_effort() -> None:
    from app import claude_models

    assert claude_models.COMPOSE.model == claude_models.OPUS
    assert claude_models.COMPOSE.effort == "medium"
    # Streamed, so a long proposal fits without hitting request timeouts.
    assert claude_models.COMPOSE.max_tokens == 64000
    # Longer than the default key check, shorter than the SDK's ten minutes.
    assert claude_models.COMPOSE_TIMEOUT == 120.0


def test_embedding_model_lives_in_the_same_module() -> None:
    from app import claude_models

    assert claude_models.STACKS_EMBEDDING_MODEL == "voyage-4-lite"
    assert claude_models.STACKS_EMBEDDING_DIMENSIONS == 1024

    elsewhere = [
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if path.name != "claude_models.py" and EMBEDDING_MODEL_ID.search(path.read_text())
    ]
    assert elsewhere == []
