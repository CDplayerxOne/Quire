"""Ask as server-sent events: progress and answer text as they arrive, then the answer.

The same shape as Compose's stream (compose_events): progress first, a comment
every HEARTBEAT_SECONDS of silence so no idle timeout ends it, and exactly one
`done` (the cited answer) or `error` (`{"detail": fixed copy}`) at the end.
`text` events carry the answer as it's written, for display only: the client
replaces it with `done`'s segments, and throws it away on `error`.

The Claude call runs in a worker thread that never touches the database. Ask
stores nothing, so when the reader leaves there's nothing to keep: a stop flag
is set, the worker closes Claude's stream at its next event, and ends quietly.
"""

import json
import logging
import queue
import threading
from collections.abc import Iterator

from . import ask, compose_events
from .claude import AskStopped, ClaudeClientFactory, ClaudeError
from .compose_events import KEEP_ALIVE, sse

logger = logging.getLogger(__name__)

ASK_FAILED = "Ask couldn't finish. Try again."


def _progress(step: str) -> str:
    return sse(json.dumps({"step": step}, separators=(",", ":")), "progress")


def _work(
    make_client: ClaudeClientFactory,
    prepared: ask.Prepared,
    out: queue.Queue,
    stop: threading.Event,
) -> None:
    """Call Claude, putting progress, text and the outcome on `out`."""

    def on_event(kind: str, value: str | None) -> None:
        out.put((kind, value))

    try:
        result = ask.answer(make_client, prepared, on_event, stop.is_set)
        # Serialized here, inside the try, so the stream still ends with one
        # `done` or `error` if the result somehow can't be.
        out.put(("done", result.model_dump_json()))
    except AskStopped:
        logger.debug("Ask stopped: the reader left")
    except ClaudeError as error:
        out.put(("error", error.message))
    except Exception as error:
        # The class only: a message could carry the doc or model text.
        logger.warning("Ask stream failed: %s", type(error).__name__)
        out.put(("error", ASK_FAILED))


def events(make_client: ClaudeClientFactory, prepared: ask.Prepared) -> Iterator[str]:
    """The stream's events, from "reading" to one `done` or `error`."""
    yield _progress("reading")
    out: queue.Queue = queue.Queue()
    stop = threading.Event()
    # A daemon, so a call still going doesn't hold up the server's shutdown.
    threading.Thread(target=_work, args=(make_client, prepared, out, stop), daemon=True).start()
    last_step: str | None = None
    try:
        while True:
            try:
                # Read through the module, so tests can shorten the heartbeat.
                kind, value = out.get(timeout=compose_events.HEARTBEAT_SECONDS)
            except queue.Empty:
                yield KEEP_ALIVE
                continue
            if kind in ("thinking", "writing"):
                if kind != last_step:
                    last_step = kind
                    yield _progress(kind)
            elif kind == "text":
                yield sse(json.dumps({"text": value}), "text")
            elif kind == "done":
                yield sse(value, "done")
                return
            else:
                yield sse(json.dumps({"detail": value}), "error")
                return
    finally:
        # Also on GeneratorExit, when the reader leaves: the worker stops the call.
        stop.set()
