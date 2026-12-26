"""The API starts without any AI provider key in the environment."""

import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent


def test_app_imports_without_any_ai_provider_key() -> None:
    # A fresh interpreter, because this test process has already imported the app.
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in ("GENAI_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "VOYAGE_API_KEY")
    }
    result = subprocess.run(
        [sys.executable, "-c", "import app.main"],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 0, result.stderr
