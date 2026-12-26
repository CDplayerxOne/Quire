"""Read a PDF's text layer without parsing an untrusted document in the API process."""

import os
import subprocess
import sys
from pathlib import Path

MAX_PAGES = 200
WALL_SECONDS = 15


class InvalidPdf(ValueError):
    pass


class ParserUnavailable(RuntimeError):
    pass


def extract_pdf_text(data: bytes) -> str:
    if not data.startswith(b"%PDF-"):
        raise InvalidPdf
    if sys.platform != "linux":
        raise ParserUnavailable("PDF imports require the resource-limited Linux worker")
    try:
        result = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).resolve())],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={},
            timeout=WALL_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise InvalidPdf from exc
    except OSError as exc:
        raise ParserUnavailable from exc
    if result.returncode == 70:
        raise ParserUnavailable
    if result.returncode != 0:
        raise InvalidPdf
    return result.stdout.decode("utf-8")


def _worker() -> int:
    # Dedicated process: resource ceilings never affect FastAPI's other requests.
    import resource

    # Reserve stdout for extracted text. Native library diagnostics are not text.
    out = os.dup(1)
    os.dup2(2, 1)
    try:
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024**2,) * 2)
        resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        import pymupdf
    except Exception:
        return 70
    try:
        with pymupdf.open(stream=sys.stdin.buffer.read(), filetype="pdf") as doc:
            if not doc.is_pdf or doc.needs_pass or not 1 <= len(doc) <= MAX_PAGES:
                return 1
            pages: list[str] = []
            size = 0
            for page in doc:
                value = page.get_text("text")
                size += len(value) + (2 if pages else 0)
                if size > 500_000 or "\x00" in value:
                    return 1
                pages.append(value)
        text = "\n\n".join(pages)
        if not text.strip():
            return 1
        with os.fdopen(out, "wb") as result:
            result.write(text.encode("utf-8"))
        return 0
    except Exception:
        return 1


if __name__ == "__main__":
    raise SystemExit(_worker())
