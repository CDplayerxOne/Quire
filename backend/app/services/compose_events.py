"""Compose as server-sent events: progress while Claude works, then the result (SPEC §3).

A Compose call can take minutes, longer than the app's proxy waits for a
silent response. The stream route sends progress as it goes, a comment every
HEARTBEAT_SECONDS of silence so no idle timeout ends it, and then exactly one
`done` (the JSON route's body) or `error` (`{"detail": fixed copy}`).

The Claude call and the write run in a worker thread with its own database
session. This generator only relays what the worker puts on a queue, so a
client that leaves mid-run doesn't lose a result its key was billed for: it's
stored as usual.
"""

import json
import logging
import queue
import re
import threading
from collections.abc import Iterator
from typing import Any

from sqlmodel import Session

from ..db.database import engine
from . import compose
from .claude import ClaudeClientFactory, ClaudeError
from .workspace_access import ComposeSessionNotFoundError, DocNotFoundError

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS = 10.0

DOC_DELETED = "This doc was deleted, so Compose's changes weren't saved."
COMPOSE_FAILED = "Compose couldn't finish. Try again."
SESSION_NOT_FOUND = "Compose session not found"

# Server-sent events end a line at CRLF, LF or a bare CR.
_SSE_LINE_BREAK = re.compile(r"\r\n|\r|\n")


def sse(data: str, event: str | None) -> str:
    """One server-sent event. Each line of the data gets its own `data:` field.

    Splitting on every kind of line break keeps model text from ending the
    event early or adding fields of its own, such as a forged `done` event.
    Copied from RE:ZERO's chat stream (backend/app/services/RAG.py at 96c1e2b).
    """
    lines = [f"event: {event}"] if event else []
    lines += [f"data: {line}" for line in _SSE_LINE_BREAK.split(data)]
    return "\n".join(lines) + "\n\n"


KEEP_ALIVE = ": keep-alive\n\n"


def _progress(step: str, changes: int | None = None) -> str:
    data: dict[str, Any] = {"step": step}
    if changes is not None:
        data["changes"] = changes
    return sse(json.dumps(data, separators=(",", ":")), "progress")


def _work(make_client: ClaudeClientFactory, prepared: compose.Prepared, out: queue.Queue) -> None:
    """Call Claude and store the result, putting progress and the outcome on `out`."""

    def on_progress(step: str, changes: int) -> None:
        out.put(("progress", (step, changes)))

    try:
        reply = compose.call(make_client, prepared, on_progress)
        with Session(engine) as session:
            result = compose.store(session, prepared, reply)
        # Serialized here, inside the try, so the stream still ends with one
        # `done` or `error` if the result somehow can't be.
        out.put(("done", result.model_dump_json()))
    except ClaudeError as error:
        out.put(("error", error.message))
    except DocNotFoundError:
        out.put(("error", DOC_DELETED))
    except ComposeSessionNotFoundError:
        out.put(("error", SESSION_NOT_FOUND))
    except Exception as error:
        # The class only: a message could carry the doc or model text.
        logger.warning("Compose stream failed: %s", type(error).__name__)
        out.put(("error", COMPOSE_FAILED))


def events(make_client: ClaudeClientFactory, prepared: compose.Prepared) -> Iterator[str]:
    """The stream's events, from "reading" to one `done` or `error`."""
    yield _progress("reading")
    out: queue.Queue = queue.Queue()
    # A daemon, so a run still going doesn't hold up the server's shutdown.
    threading.Thread(target=_work, args=(make_client, prepared, out), daemon=True).start()
    last: tuple[str, int] | None = None
    while True:
        try:
            kind, value = out.get(timeout=HEARTBEAT_SECONDS)
        except queue.Empty:
            yield KEEP_ALIVE
            continue
        if kind == "progress":
            if value != last:
                last = value
                step, changes = value
                yield _progress(step, changes if step == "writing" else None)
        elif kind == "done":
            yield sse(value, "done")
            return
        else:
            yield sse(json.dumps({"detail": value}), "error")
            return
