"""Build a new doc from a brief and the sources the user picked (SPEC §6). Access checks are the caller's.

Claude writes one markdown doc; each `##` section becomes a text block
(doc_build_sections). The sections streamed while Claude writes are a
preview: the stored doc is the final text, split again, because a
server-side fallback can continue the text after the deltas were read.

The doc is written only when the build finishes, in one commit, so nothing
partial is ever stored. The sources go as their chunks, each with a short
ref, as Compose's do. The build reads only picked sources; Compose and Ask
also search (SPEC §10). The brief and the sources used aren't recorded yet.
"""

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from pydantic import ValidationError
from sqlmodel import Session, select

from ..db.database import engine
from ..db.models import Workspace
from ..schemas.doc_build import DocBuildRequest
from ..schemas.docs import MAX_BLOCKS, MAX_MARKDOWN, MAX_TITLE, DocCreate, DocRead, TextBlock
from . import api_keys, claude, compose, compose_prompt, doc_build_prompt, docs
from .api_keys import KeyBox
from .claude import ClaudeClientFactory, ClaudeError
from .doc_build_sections import Event, SectionSplitter, Title, split

logger = logging.getLogger(__name__)

UNTITLED = "Untitled doc"
WORKSPACE_DELETED = "This workspace was deleted, so the doc wasn't saved."


class WorkspaceDeletedError(Exception):
    def __init__(self) -> None:
        super().__init__(WORKSPACE_DELETED)


# What build() reports as it goes: "thinking" or "writing", or an event of
# the preview (the title, a section starting, a section written).
Progress = Callable[[str | Event], None]


@dataclass(frozen=True)
class Prepared:
    """A checked build request, as plain values: no database row, so no session needed."""

    workspace_id: int
    workspace_public_id: uuid.UUID
    title: str | None
    sources_json: str | None
    # What each chunk ref in sources_json names.
    chunk_refs: dict[str, compose_prompt.ChunkRef]
    brief_json: str
    # Kept out of reprs, so it can't show in a traceback or a log line.
    api_key: str = field(repr=False)


def prepare(
    session: Session, box: KeyBox, user_id: int, workspace: Workspace, body: DocBuildRequest
) -> Prepared:
    """Check a build request and gather what the call needs. Nothing is sent yet.

    Raises StacksSourceNotFoundError, compose.SourcesTooLongError,
    KeyNotSavedError or UndecryptableKeyError. Ends the read, so no
    transaction stays open while Claude writes.
    """
    assert workspace.id is not None
    workspace_id, workspace_public_id = workspace.id, workspace.public_id
    sources = compose.picked_sources(session, workspace_id, body.source_ids)
    api_key = api_keys.load_key(session, box, user_id, api_keys.ANTHROPIC)
    texts, chunk_refs = compose.chunked_sources(session, sources)
    session.rollback()
    return Prepared(
        workspace_id=workspace_id,
        workspace_public_id=workspace_public_id,
        title=body.title,
        sources_json=compose_prompt.sources_context(texts) if texts else None,
        chunk_refs=chunk_refs,
        brief_json=doc_build_prompt.brief_context(body.brief, body.title),
        api_key=api_key,
    )


def _blocks(text: str) -> tuple[str | None, list[TextBlock]]:
    """The H1 and one text block per section, or BUILD_UNUSABLE if they can't be a doc."""
    h1, sections = split(text)
    if not sections or len(sections) > MAX_BLOCKS:
        logger.warning("The doc build got %d sections", len(sections))
        raise ClaudeError(claude.BUILD_UNUSABLE)
    try:
        blocks = [TextBlock(type="text", markdown=section.markdown) for section in sections]
    except ValidationError:
        # The class only: the error quotes the section.
        logger.warning("A built section isn't a valid block (over %d characters?)", MAX_MARKDOWN)
        raise ClaudeError(claude.BUILD_UNUSABLE) from None
    return h1, blocks


def _store(prepared: Prepared, title: str, blocks: list[TextBlock]) -> DocRead:
    with Session(engine) as session:
        # FOR SHARE: the workspace can't be deleted while its new doc is written.
        workspace = session.exec(
            select(Workspace)
            .where(Workspace.id == prepared.workspace_id)
            .with_for_update(read=True)
        ).first()
        if workspace is None:
            raise WorkspaceDeletedError
        return docs.create_doc(session, workspace, DocCreate(title=title, blocks=blocks))


def build(make_client: ClaudeClientFactory, prepared: Prepared, put: Progress) -> DocRead:
    """Have Claude write the doc, reporting the preview through `put`, then store it.

    Raises ClaudeError if Claude fails, declines, runs out of tokens or writes
    nothing that makes a doc, and WorkspaceDeletedError if the workspace went
    while Claude wrote. On any of them nothing is stored.
    """
    splitter = SectionSplitter()

    def report(events: list[Event]) -> None:
        for event in events:
            # A title the user gave is the doc's title, not the model's H1.
            if not (isinstance(event, Title) and prepared.title is not None):
                put(event)

    def on_event(kind: str, text: str | None) -> None:
        if kind == "text":
            report(splitter.feed(text or ""))
        else:
            put(kind)

    if prepared.title is not None:
        put(Title(prepared.title))
    built = claude.write_doc(
        make_client(prepared.api_key),
        sources_json=prepared.sources_json,
        brief_json=prepared.brief_json,
        on_event=on_event,
    )
    report(splitter.finish())
    h1, blocks = _blocks(built.text)
    title = prepared.title or (h1 or "").strip()[:MAX_TITLE].strip() or UNTITLED
    return _store(prepared, title, blocks)
