"""The doc build as server-sent events: progress and each section, then the stored doc.

The same relay as Compose's stream (compose_events): a worker thread with
its own database session calls Claude and stores the doc, putting what it
sees on a queue, and this generator relays the queue with a keep-alive
comment every HEARTBEAT_SECONDS of silence. A client that leaves mid-build
doesn't cancel it: the doc is still stored. The stream ends with exactly one
`done` (the stored doc) or `error` (`{"detail": fixed copy}`).
"""

import json
import logging
import queue
import threading
from collections.abc import Iterator
from typing import Any

from . import doc_build
from .claude import ClaudeClientFactory, ClaudeError
from .compose_events import HEARTBEAT_SECONDS as _COMPOSE_HEARTBEAT
from .compose_events import KEEP_ALIVE, sse
from .doc_build_sections import Event, Section, SectionStart, Title

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS = _COMPOSE_HEARTBEAT

BUILD_FAILED = "Couldn't build this doc. Try again."


def _json(value: dict[str, Any]) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _event(item: str | Event) -> str:
    if isinstance(item, str):
        return sse(_json({"step": item}), "progress")
    if isinstance(item, Title):
        return sse(_json({"title": item.text}), "title")
    if isinstance(item, SectionStart):
        return sse(_json({"index": item.index, "heading": item.heading}), "section_start")
    assert isinstance(item, Section)
    data = {"index": item.index, "heading": item.heading, "markdown": item.markdown}
    return sse(_json(data), "section")


def _work(make_client: ClaudeClientFactory, prepared: doc_build.Prepared, out: queue.Queue) -> None:
    """Build and store the doc, putting each event and the outcome on `out`."""
    try:
        doc = doc_build.build(make_client, prepared, lambda item: out.put(("event", item)))
        out.put(("done", doc.model_dump_json()))
    except ClaudeError as error:
        out.put(("error", error.message))
    except doc_build.WorkspaceDeletedError:
        out.put(("error", doc_build.WORKSPACE_DELETED))
    except Exception as error:
        # The class only: a message could carry the brief or model text.
        logger.warning("Doc build stream failed: %s", type(error).__name__)
        out.put(("error", BUILD_FAILED))


def events(make_client: ClaudeClientFactory, prepared: doc_build.Prepared) -> Iterator[str]:
    """The stream's events, from "reading" to one `done` or `error`."""
    yield _event("reading")
    out: queue.Queue = queue.Queue()
    # A daemon, so a build still going doesn't hold up the server's shutdown.
    threading.Thread(target=_work, args=(make_client, prepared, out), daemon=True).start()
    while True:
        try:
            kind, value = out.get(timeout=HEARTBEAT_SECONDS)
        except queue.Empty:
            yield KEEP_ALIVE
            continue
        if kind == "event":
            yield _event(value)
        elif kind == "done":
            yield sse(value, "done")
            return
        else:
            yield sse(_json({"detail": value}), "error")
            return
