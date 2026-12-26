"""Ask: answer a question about a doc, citing the sources the user picked (SPEC §3).

Ask is read-only and its threads are temporary: nothing here writes to the
database. Access checks are the caller's.

Like Compose, Ask reads only the sources the user picked, sent whole, with no
search over the Stacks index (search scope is open in SPEC §10). Each source
goes to Claude as a custom-content document with one text block per Stacks
chunk, so a citation's block range maps exactly onto chunk ids.

Citations are untrusted model output. Each is checked against the sources as
they were sent, and anything out of range is dropped; only the count is
logged. An excerpt is cut from our own copy of the source, never the model's
`cited_text`.
"""

import logging
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlmodel import Session, col, select

from ..db.models import Doc, StacksChunk, Workspace
from ..schemas.ask import AskAnswer, AskCitation, AskRequest, AskSegment
from . import api_keys, ask_prompt, claude, compose, compose_prompt
from .api_keys import KeyBox
from .ask_prompt import AskChunk, AskSource
from .claude import ClaudeClientFactory

__all__ = ["AskChunk", "AskSource", "Prepared", "answer", "cited_answer", "prepare"]

logger = logging.getLogger(__name__)

# An excerpt shows at most this many code points of the cited passage.
MAX_EXCERPT = 600

QUOTE_GONE = (
    "The text you selected isn't in this doc any more. Reload the doc, then select it again."
)
QUOTE_NOT_TEXT = "Ask works on text. Select text in a paragraph, then try again."


class QuoteGoneError(Exception):
    def __init__(self) -> None:
        super().__init__(QUOTE_GONE)


class QuoteNotTextError(Exception):
    def __init__(self) -> None:
        super().__init__(QUOTE_NOT_TEXT)


@dataclass(frozen=True)
class Prepared:
    """A checked Ask request, as plain values: no database row, so no session needed."""

    sources: tuple[AskSource, ...]
    doc_json: str
    # Earlier turns as (question text sent, answer), oldest first.
    history: tuple[tuple[str, str], ...]
    question_text: str
    # Kept out of reprs, so it can't show in a traceback or a log line.
    api_key: str = field(repr=False)


def _excerpt(text: str) -> str:
    return text if len(text) <= MAX_EXCERPT else text[:MAX_EXCERPT] + "…"


def _citation(raw: Any, sources: Sequence[AskSource]) -> AskCitation | None:
    """Our citation for one of Claude's, or None if it doesn't fit what was sent."""
    if getattr(raw, "type", None) != "content_block_location":
        return None
    index, first, end = raw.document_index, raw.start_block_index, raw.end_block_index
    if not 0 <= index < len(sources):
        return None
    source = sources[index]
    # end_block_index is exclusive (API docs: "0-indexed with exclusive end indices").
    if not 0 <= first < end <= len(source.chunks):
        return None
    cited = source.chunks[first:end]
    start, stop = cited[0].start, cited[-1].end
    return AskCitation(
        source_id=source.id,
        source_title=source.title,
        chunk_ids=[chunk.id for chunk in cited],
        start=start,
        end=stop,
        excerpt=_excerpt(source.text[start:stop]),
    )


def cited_answer(content: Sequence[Any], sources: Sequence[AskSource], model: str) -> AskAnswer:
    """Claude's final content as segments and checked citations.

    Each text block becomes a segment, in order, so text written after a
    mid-output fallback follows what came before it. Empty segments are dropped.
    """
    citations: list[AskCitation] = []
    index_of: dict[tuple[uuid.UUID, tuple[uuid.UUID, ...]], int] = {}
    segments: list[AskSegment] = []
    dropped = 0
    for block in content:
        # An empty block has no segment to point at its citations.
        if getattr(block, "type", None) != "text" or not block.text:
            continue
        refs: list[int] = []
        for raw in block.citations or []:
            citation = _citation(raw, sources)
            if citation is None:
                dropped += 1
                continue
            key = (citation.source_id, tuple(citation.chunk_ids))
            if key not in index_of:
                index_of[key] = len(citations)
                citations.append(citation)
            if index_of[key] not in refs:
                refs.append(index_of[key])
        segments.append(AskSegment(text=block.text, citations=refs))
    if dropped:
        logger.info("Ask dropped %d citations that didn't fit the sources", dropped)
    return AskAnswer(segments=segments, citations=citations, model=model)


def prepare(
    session: Session,
    box: KeyBox,
    user_id: int,
    doc: Doc,
    workspace: Workspace,
    body: AskRequest,
) -> Prepared:
    """Check an Ask request and gather what the call needs. Nothing is sent yet.

    Raises StacksSourceNotFoundError, compose.SourcesTooLongError,
    compose.DocTooLongError, QuoteGoneError, QuoteNotTextError,
    KeyNotSavedError or UndecryptableKeyError. Ends the read, so no
    transaction stays open while Claude works.
    """
    assert workspace.id is not None
    # Copied out: the rollback below expires every loaded row.
    title, blocks = doc.title, list(doc.blocks)

    picked = compose.picked_sources(session, workspace.id, body.source_ids)
    chunks_by_source: dict[int | None, list[AskChunk]] = {source.id: [] for source in picked}
    if picked:
        rows = session.exec(
            select(StacksChunk)
            .where(col(StacksChunk.source_id).in_(list(chunks_by_source)))
            .order_by(col(StacksChunk.source_id), col(StacksChunk.position))
        ).all()
        for row in rows:
            chunks_by_source[row.source_id].append(
                AskChunk(id=row.public_id, start=row.start, end=row.end)
            )
    doc_json = compose_prompt.doc_context(title, blocks)
    if len(doc_json) > compose.MAX_DOC_TEXT:
        raise compose.DocTooLongError
    if body.quote is not None:
        block = next((b for b in blocks if b["id"] == str(body.quote.block_id)), None)
        if block is None:
            raise QuoteGoneError
        if block["type"] != "text":
            raise QuoteNotTextError
    api_key = api_keys.load_key(session, box, user_id, api_keys.ANTHROPIC)
    sources = tuple(
        sorted(
            (
                AskSource(
                    id=source.public_id,
                    title=source.title,
                    text=source.text,
                    chunks=tuple(chunks_by_source[source.id]),
                )
                for source in picked
                # A source with no chunks has nothing to cite or send.
                if chunks_by_source[source.id]
            ),
            key=lambda source: str(source.id),
        )
    )
    session.rollback()

    quote = body.quote.text if body.quote is not None else None
    history = tuple(
        (ask_prompt.question_text(quote if index == 0 else None, turn.question), turn.answer)
        for index, turn in enumerate(body.history)
    )
    question = ask_prompt.question_text(None if history else quote, body.question)
    return Prepared(
        sources=sources,
        doc_json=doc_json,
        history=history,
        question_text=question,
        api_key=api_key,
    )


def answer(
    make_client: ClaudeClientFactory,
    prepared: Prepared,
    on_event: claude.AskEvent,
    should_stop: Callable[[], bool],
) -> AskAnswer:
    """Ask Claude and map its cited answer. Raises ClaudeError or claude.AskStopped.

    Needs no database session.
    """
    reply = claude.answer_question(
        make_client(prepared.api_key),
        documents=ask_prompt.documents(prepared.sources),
        doc_json=prepared.doc_json,
        question_text=prepared.question_text,
        history=list(prepared.history),
        on_event=on_event,
        should_stop=should_stop,
    )
    return cited_answer(reply.content, prepared.sources, reply.model)
