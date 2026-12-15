"""Gemini is used only to embed text; everything that generates text uses Claude."""

import re
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
GENAI_IMPORT = re.compile(
    r"^\s*(?:from google import genai|from google\.genai\b|import google\.genai)", re.M
)


def test_google_genai_is_imported_only_by_embeddings() -> None:
    importers = sorted(
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if GENAI_IMPORT.search(path.read_text())
    )

    assert importers == ["services/embeddings.py"]


def test_gemini_is_not_used_to_generate_text() -> None:
    users = sorted(
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if "generate_content" in path.read_text()
    )

    assert users == []
