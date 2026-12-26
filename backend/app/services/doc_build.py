"""Build a new doc from a brief and the sources the user picked (SPEC §6). Access checks are the caller's.

Claude writes one markdown doc; each `##` section becomes a text block
(doc_build_sections). The sections streamed while Claude writes are a
preview: the stored doc is the final text, split again, because a
server-side fallback can continue the text after the deltas were read.

The doc is written only when the build finishes, in one commit, so nothing
partial is ever stored. The sources go as their chunks, each with a short
ref, as Compose's do. The build reads only picked sources; Compose and Ask
also search (SPEC §10). The brief isn't recorded yet.

Claude ends each section with a `[sources: c1, c4]` line. Those lines become
the block's sources (the chunks it draws on, SPEC §10) and are taken out of
the markdown, in the preview as well as the stored doc. Refs Claude wasn't
given are dropped.
"""

import logging
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from pydantic import ValidationError
from sqlmodel import Session, select

from ..db.database import engine
from ..db.models import Workspace
from ..schemas.doc_build import DocBuildRequest
from ..schemas.docs import (
    MAX_BLOCKS,
    MAX_MARKDOWN,
    MAX_TITLE,
    BlockSource,
    DocCreate,
    DocRead,
    TextBlock,
)
from . import api_keys, claude, compose, compose_prompt, doc_build_prompt, docs
from .api_keys import KeyBox
from .claude import ClaudeClientFactory, ClaudeError
from .doc_build_sections import (
    Event,
    Section,
    SectionSplitter,
    SectionStart,
    Title,
    plain_heading,
    split,
)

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


_MARKER = re.compile(r"^\[sources:\s*(c\d+(?:\s*,\s*c\d+)*)?\s*\]$")
_REF = re.compile(r"c\d+")
# As in doc_build_sections: up to three spaces of indent, three or more marks.
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_H2 = re.compile(r"^ {0,3}##(?:[ \t]+(.*))?$")


def _closes(line: str, fence: str) -> bool:
    stripped = line.strip()
    return (
        len(line) - len(line.lstrip(" ")) <= 3
        and len(stripped) >= len(fence)
        and set(stripped) == {fence[0]}
    )


def _without_markers(markdown: str) -> tuple[str, list[str]]:
    """The markdown without its marker lines (outside fences), trimmed, and their refs."""
    kept: list[str] = []
    refs: list[str] = []
    fence: str | None = None
    for line in markdown.split("\n"):
        if fence is not None:
            if _closes(line, fence):
                fence = None
        elif opened := _FENCE.match(line):
            fence = opened.group(1)
        elif marker := _MARKER.match(line.strip()):
            refs += _REF.findall(marker.group(1) or "")
            continue
        kept.append(line)
    markdown = "\n".join(kept).strip()
    # A "##" with no heading text and nothing under it is no section, as in
    # doc_build_sections; without this its marker would have kept it.
    if (bare := _H2.match(markdown)) and not plain_heading(bare.group(1) or ""):
        markdown = ""
    return markdown, refs


def take_sources(
    markdown: str, chunk_refs: dict[str, compose_prompt.ChunkRef]
) -> tuple[str, list[BlockSource]]:
    """A section's markdown without its `[sources: ...]` lines, and the chunks they name.

    Only lines that are exactly a marker, outside ``` and ~~~ fences, count.
    The refs of all of them are joined in order; unknown ones are dropped.
    """
    kept, refs = _without_markers(markdown)
    sources, unknown = compose.block_sources(refs, chunk_refs)
    if unknown:
        logger.info("The doc build dropped %d unknown chunk refs", unknown)
    return kept, sources


def _blocks(
    text: str, chunk_refs: dict[str, compose_prompt.ChunkRef]
) -> tuple[str | None, list[TextBlock]]:
    """The H1 and one text block per section, or BUILD_UNUSABLE if they can't be a doc."""
    h1, split_sections = split(text)
    sections = [take_sources(section.markdown, chunk_refs) for section in split_sections]
    # A section that was only a sources line is no section.
    sections = [(markdown, sources) for markdown, sources in sections if markdown]
    if not sections or len(sections) > MAX_BLOCKS:
        logger.warning("The doc build got %d sections", len(sections))
        raise ClaudeError(claude.BUILD_UNUSABLE)
    try:
        blocks = [
            TextBlock(type="text", markdown=markdown, sources=sources)
            for markdown, sources in sections
        ]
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
    # The splitter's section index -> the preview's. A section that was only a
    # sources line is dropped, so the preview numbers sections as the stored doc.
    shown: dict[int, int] = {}

    def renumbered(event: Event) -> Event | None:
        if isinstance(event, SectionStart):
            index = shown.setdefault(event.index, len(shown))
            return SectionStart(index, event.heading)
        if isinstance(event, Section):
            markdown, _ = _without_markers(event.markdown)
            if not markdown:
                return None
            index = shown.setdefault(event.index, len(shown))
            return Section(index, event.heading, markdown)
        return event

    def report(events: list[Event]) -> None:
        for event in events:
            # A title the user gave is the doc's title, not the model's H1.
            if isinstance(event, Title) and prepared.title is not None:
                continue
            if (shown_event := renumbered(event)) is not None:
                put(shown_event)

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
    h1, blocks = _blocks(built.text, prepared.chunk_refs)
    title = prepared.title or (h1 or "").strip()[:MAX_TITLE].strip() or UNTITLED
    return _store(prepared, title, blocks)
