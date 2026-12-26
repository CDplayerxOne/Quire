"""Compose: turn a prompt into proposed changes to a doc (SPEC §3). Access checks are the caller's.

Compose never writes to the doc. It stores ProposedChanges, which the user
accepts or rejects one by one.

Compose reads the sources the user picked, sent whole as their chunks, and
also searches the rest of the doc's workspace in Stacks for the prompt
(stacks_search, SPEC §10 "AI search scope"): up to 8 found chunks go after
the cached doc, so search never changes the cached prefix. If search can't
run, Compose uses the picked sources only. The cap on the picked sources'
size keeps each request's cost on the user's own key reasonable.

What Claude returns is untrusted data. Every change is checked against the
doc as it was sent: a change that names a block the doc doesn't have, quotes
text that isn't in its block exactly once, or fails validation is dropped.
Nothing about a dropped change is logged but the count.

Accepting a change applies it to the doc as it is now, not as Compose saw it:
an edit's quote is found again the way anchors are (SPEC §10), and a change
whose block or quote is gone no longer fits and changes nothing. An accepted
edit with sources also drops the block's outdated chunks from the sources it
cites. The doc's new blocks, its history entry and the change's new status
are one commit.
"""

import logging
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from sqlalchemy import func
from sqlmodel import Session, col, select

from ..db.models import (
    ComposeSession,
    Doc,
    DocVersion,
    ProposedChange,
    StacksChunk,
    StacksSource,
    Workspace,
)
from ..schemas.compose import (
    AcceptResponse,
    ChangePayload,
    ComposeRequest,
    ComposeResponse,
    ComposeSessionDetail,
    ComposeSessionRead,
    DeleteBlock,
    EditText,
    InsertBlock,
    ProposedChangeRead,
    Summary,
)
from ..schemas.docs import MAX_BLOCK_SOURCES, Blocks, BlockSource, TextBlock
from . import api_keys, claude, compose_prompt, docs, stacks_search
from .anchors import AnchorRangeError, anchor_at, reanchor
from .api_keys import KeyBox
from .claude import ClaudeClientFactory, ClaudeError
from .workspace_access import (
    ComposeSessionNotFoundError,
    DocNotFoundError,
    StacksSourceNotFoundError,
    owned_compose_session,
)

logger = logging.getLogger(__name__)

# All picked sources together, in code points.
MAX_SOURCE_TEXT = 400_000
# The doc as Compose sends it (doc_context's JSON), in code points. With the
# sources' cap, a request stays well inside the model's context window.
MAX_DOC_TEXT = 400_000
# Claude's note is shown to the user; a runaway one is cut.
MAX_MESSAGE = 2_000

SOURCES_TOO_LONG = "These sources are too long to use together. Pick fewer sources."
DOC_TOO_LONG = (
    "This doc is too long for Compose. Move some sections into another doc, then try again."
)


ALREADY_DECIDED = "This change was already accepted or rejected."
NO_LONGER_FITS = "This change no longer fits the doc. Reject it, or ask Compose again."


class SourcesTooLongError(Exception):
    def __init__(self) -> None:
        super().__init__(SOURCES_TOO_LONG)


class DocTooLongError(Exception):
    def __init__(self) -> None:
        super().__init__(DOC_TOO_LONG)


class ChangeAlreadyDecidedError(Exception):
    def __init__(self) -> None:
        super().__init__(ALREADY_DECIDED)


class ChangeNoLongerFitsError(Exception):
    def __init__(self) -> None:
        super().__init__(NO_LONGER_FITS)


# What Claude sends back (compose_prompt.OUTPUT_SCHEMA), checked again here
# because model output is never trusted.
class _Raw(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class _RawEdit(_Raw):
    kind: Literal["edit_text"]
    block_id: uuid.UUID = Field(strict=False)
    quote: str
    replacement: str
    sources: list[str]
    summary: Summary


class _RawInsert(_Raw):
    kind: Literal["insert_block"]
    after_block_id: uuid.UUID | None = Field(strict=False)
    markdown: str
    sources: list[str]
    summary: Summary


class _RawDelete(_Raw):
    kind: Literal["delete_block"]
    block_id: uuid.UUID = Field(strict=False)
    summary: Summary


_RAW_CHANGE: TypeAdapter[_RawEdit | _RawInsert | _RawDelete] = TypeAdapter(
    Annotated[_RawEdit | _RawInsert | _RawDelete, Field(discriminator="kind")]
)


@dataclass(frozen=True)
class _Usable:
    payload: ChangePayload
    summary: str


def picked_sources(
    session: Session, workspace_id: int, source_ids: list[uuid.UUID]
) -> list[StacksSource]:
    """Load the sources the user picked, all in the doc's own workspace.

    Shared by Compose, Ask and the doc build, which read only picked sources.
    """
    if not source_ids:
        return []
    sources = list(
        session.exec(
            select(StacksSource).where(
                col(StacksSource.public_id).in_(source_ids),
                StacksSource.workspace_id == workspace_id,
            )
        ).all()
    )
    if len(sources) != len(source_ids):
        raise StacksSourceNotFoundError
    if sum(len(source.text) for source in sources) > MAX_SOURCE_TEXT:
        raise SourcesTooLongError
    return sources


def chunked_sources(
    session: Session, sources: list[StacksSource]
) -> tuple[list[compose_prompt.SourceText], dict[str, compose_prompt.ChunkRef]]:
    """The sources as Compose and the doc build send them, and what each chunk ref names.

    Sources go in id order and their chunks in position order, numbered c1, c2,
    ... across all of them, so the same picks give the same refs and bytes.
    """
    ordered = sorted(sources, key=lambda source: str(source.public_id))
    by_source: dict[int | None, list[StacksChunk]] = {source.id: [] for source in ordered}
    if ordered:
        rows = session.exec(
            select(StacksChunk)
            .where(col(StacksChunk.source_id).in_(list(by_source)))
            .order_by(col(StacksChunk.source_id), col(StacksChunk.position))
        ).all()
        for row in rows:
            by_source[row.source_id].append(row)
    texts: list[compose_prompt.SourceText] = []
    refs: dict[str, compose_prompt.ChunkRef] = {}
    for source in ordered:
        chunks = []
        for row in by_source[source.id]:
            ref = f"c{len(refs) + 1}"
            refs[ref] = compose_prompt.ChunkRef(
                chunk_id=row.public_id, source_id=source.public_id, content_hash=row.content_hash
            )
            chunks.append(
                compose_prompt.SourceChunk(
                    ref=ref,
                    chunk_id=row.public_id,
                    source_id=source.public_id,
                    content_hash=row.content_hash,
                    text=row.text,
                )
            )
        texts.append(
            compose_prompt.SourceText(id=source.public_id, title=source.title, chunks=tuple(chunks))
        )
    return texts, refs


def _session_for_doc(
    session: Session, user_id: int, doc_id: int, session_id: uuid.UUID
) -> ComposeSession:
    compose_session = owned_compose_session(session, user_id, session_id)
    if compose_session.doc_id != doc_id:
        raise ComposeSessionNotFoundError
    return compose_session


def block_sources(
    refs: list[str], chunk_refs: dict[str, compose_prompt.ChunkRef]
) -> tuple[list[BlockSource], int]:
    """The chunks that refs name, in order, without repeats, at most MAX_BLOCK_SOURCES.

    Refs Claude wasn't given are dropped, not the change: the text may still be
    good, it just can't claim those sources. Returns the count dropped too.
    """
    found: list[BlockSource] = []
    seen: set[uuid.UUID] = set()
    unknown = 0
    for ref in refs:
        named = chunk_refs.get(ref)
        if named is None:
            unknown += 1
            continue
        if named.chunk_id in seen:
            continue
        seen.add(named.chunk_id)
        found.append(
            BlockSource(
                chunk_id=named.chunk_id,
                source_id=named.source_id,
                content_hash=named.content_hash,
            )
        )
    return found[:MAX_BLOCK_SOURCES], unknown


def merged_sources(existing: list[Any], added: list[BlockSource]) -> list[dict[str, Any]]:
    """A block's sources with `added` after them, without repeated chunks, capped."""
    result = list(existing)
    seen = {item.get("chunk_id") for item in existing if isinstance(item, dict)}
    for item in added:
        dumped = item.model_dump(mode="json")
        if dumped["chunk_id"] not in seen:
            seen.add(dumped["chunk_id"])
            result.append(dumped)
    return result[:MAX_BLOCK_SOURCES]


def _usable(
    raw: Any, blocks: list[dict[str, Any]], chunk_refs: dict[str, compose_prompt.ChunkRef]
) -> tuple[_Usable | None, int]:
    """The stored form of one change Claude proposed, or None if it doesn't fit the doc.

    Also returns how many of its chunk refs were unknown and dropped.
    """
    try:
        change = _RAW_CHANGE.validate_python(raw)
    except ValidationError:
        return None, 0
    unknown = 0
    by_id = {block["id"]: block for block in blocks}
    payload: ChangePayload
    try:
        if isinstance(change, _RawEdit):
            block = by_id.get(str(change.block_id))
            if block is None or block["type"] != "text" or not change.quote:
                return None, 0
            markdown = block.get("markdown", "")
            start = markdown.find(change.quote)
            # Exactly once, counting overlapping repeats, or the range is ambiguous.
            if start == -1 or markdown.find(change.quote, start + 1) != -1:
                return None, 0
            anchor = anchor_at(change.block_id, markdown, start, start + len(change.quote))
            sources, unknown = block_sources(change.sources, chunk_refs)
            payload = EditText(anchor=anchor, markdown=change.replacement, sources=sources)
        elif isinstance(change, _RawInsert):
            if change.after_block_id is not None and str(change.after_block_id) not in by_id:
                return None, 0
            if not change.markdown.strip():
                return None, 0
            sources, unknown = block_sources(change.sources, chunk_refs)
            # A fresh id: Claude never chooses a block's id.
            new_block = TextBlock(
                id=uuid.uuid4(), type="text", markdown=change.markdown, sources=sources
            )
            payload = InsertBlock(after_block_id=change.after_block_id, block=new_block)
        else:
            if str(change.block_id) not in by_id:
                return None, 0
            payload = DeleteBlock(block_id=change.block_id)
    except (AnchorRangeError, ValidationError):
        return None, 0
    return _Usable(payload=payload, summary=change.summary), unknown


def _usable_changes(
    output: dict[str, Any],
    blocks: list[dict[str, Any]],
    chunk_refs: dict[str, compose_prompt.ChunkRef],
) -> tuple[str, list[_Usable]]:
    message = output.get("message")
    raw_changes = output.get("changes")
    if not isinstance(message, str) or not isinstance(raw_changes, list):
        logger.warning("Compose output is missing its message or changes")
        raise ClaudeError(claude.COMPOSE_UNUSABLE)
    considered = raw_changes[: compose_prompt.MAX_CHANGES]
    usable: list[_Usable] = []
    unknown_refs = 0
    for raw in considered:
        change, unknown = _usable(raw, blocks, chunk_refs)
        unknown_refs += unknown
        if change is not None:
            usable.append(change)
    if unknown_refs:
        logger.info("Compose dropped %d unknown chunk refs", unknown_refs)
    dropped = len(raw_changes) - len(usable)
    if dropped:
        logger.info("Compose dropped %d of %d proposed changes", dropped, len(raw_changes))
    if raw_changes and not usable:
        raise ClaudeError(claude.COMPOSE_UNUSABLE)
    return message.strip()[:MAX_MESSAGE], usable


def _session_read(compose_session: ComposeSession, doc_public_id: uuid.UUID) -> ComposeSessionRead:
    return ComposeSessionRead.model_validate(
        {
            "id": compose_session.public_id,
            "doc_id": doc_public_id,
            "created_at": compose_session.created_at,
            "updated_at": compose_session.updated_at,
        }
    )


def _change_read(
    change: ProposedChange, session_public_id: uuid.UUID, doc_public_id: uuid.UUID
) -> ProposedChangeRead:
    return ProposedChangeRead.model_validate(
        {
            "id": change.public_id,
            "session_id": session_public_id,
            "doc_id": doc_public_id,
            "position": change.position,
            "kind": change.kind,
            "change": change.change,
            "summary": change.summary,
            "prompt": change.prompt,
            "status": change.status,
            "base_revision": change.base_revision,
            "created_at": change.created_at,
            "decided_at": change.decided_at,
        }
    )


@dataclass(frozen=True)
class Prepared:
    """A checked Compose request, as plain values: no database row, so no session needed."""

    doc_id: int
    doc_public_id: uuid.UUID
    workspace_id: int
    user_id: int
    blocks: list[dict[str, Any]]
    revision: int
    session_pk: int | None
    # Every source the request carries (picked and found), as each change records them.
    picked: list[dict[str, str]]
    sources_json: str | None
    # What each chunk ref in sources_json and found_json names, for checking what Claude cites.
    chunk_refs: dict[str, compose_prompt.ChunkRef]
    doc_json: str
    prompt: str
    # Chunks search found outside the picked sources, or None when it found none.
    found_json: str | None
    # Kept out of reprs, so it can't show in a traceback or a log line.
    api_key: str = field(repr=False)


def prepare(
    session: Session,
    box: KeyBox,
    user_id: int,
    doc: Doc,
    workspace: Workspace,
    body: ComposeRequest,
    transport: httpx.BaseTransport | None = None,
) -> Prepared:
    """Check a Compose request and gather what the call needs, search included. Nothing is sent yet.

    Raises StacksSourceNotFoundError, SourcesTooLongError,
    ComposeSessionNotFoundError, DocTooLongError, KeyNotSavedError or
    UndecryptableKeyError. Search failures never raise. Ends the read, so no
    transaction stays open while Voyage or Claude works. `transport` is
    Voyage's (tests replace it).
    """
    assert doc.id is not None and workspace.id is not None
    # Copied out: the rollback below expires every loaded row.
    doc_id, doc_public_id, workspace_id = doc.id, doc.public_id, workspace.id
    title, blocks, revision = doc.title, list(doc.blocks), doc.revision

    sources = picked_sources(session, workspace_id, body.source_ids)
    session_pk: int | None = None
    if body.session_id is not None:
        session_pk = _session_for_doc(session, user_id, doc_id, body.session_id).id
    doc_json = compose_prompt.doc_context(title, blocks)
    if len(doc_json) > MAX_DOC_TEXT:
        raise DocTooLongError
    api_key = api_keys.load_key(session, box, user_id, api_keys.ANTHROPIC)
    picked = sorted(
        ({"id": str(source.public_id), "content_hash": source.content_hash} for source in sources),
        key=lambda item: item["id"],
    )
    texts, chunk_refs = chunked_sources(session, sources)
    picked_pks = {source.id for source in sources if source.id is not None}
    session.rollback()
    found = stacks_search.search(
        session, workspace_id, body.prompt, exclude_source_ids=picked_pks, transport=transport
    )
    found_refs = []
    for chunk in found:
        ref = f"c{len(chunk_refs) + 1}"
        chunk_refs[ref] = compose_prompt.ChunkRef(
            chunk_id=chunk.chunk_id, source_id=chunk.source_id, content_hash=chunk.content_hash
        )
        found_refs.append((ref, chunk))
    # A change records every source it was given: the picked ones, then those search
    # found chunks in (each once), sorted by id.
    found_sources = {str(chunk.source_id): chunk.source_content_hash for chunk in found}
    recorded = picked + [{"id": i, "content_hash": h} for i, h in found_sources.items()]
    return Prepared(
        doc_id=doc_id,
        doc_public_id=doc_public_id,
        workspace_id=workspace_id,
        user_id=user_id,
        blocks=blocks,
        revision=revision,
        session_pk=session_pk,
        picked=sorted(recorded, key=lambda item: item["id"]),
        sources_json=compose_prompt.sources_context(texts) if texts else None,
        chunk_refs=chunk_refs,
        doc_json=doc_json,
        prompt=body.prompt,
        found_json=compose_prompt.found_context(found_refs) if found_refs else None,
        api_key=api_key,
    )


def call(
    make_client: ClaudeClientFactory,
    prepared: Prepared,
    on_progress: claude.ComposeProgress | None = None,
) -> claude.ComposeReply:
    """Ask Claude for changes. Raises ClaudeError. Needs no database session."""
    return claude.compose_changes(
        make_client(prepared.api_key),
        sources_json=prepared.sources_json,
        doc_json=prepared.doc_json,
        prompt=prepared.prompt,
        found_json=prepared.found_json,
        on_progress=on_progress,
    )


def store(session: Session, prepared: Prepared, reply: claude.ComposeReply) -> ComposeResponse:
    """Store the changes in `reply` that fit the doc as Compose saw it. The doc isn't changed.

    Raises ClaudeError if Claude proposed changes and none fit, DocNotFoundError
    if the doc was deleted meanwhile, or ComposeSessionNotFoundError if the
    session was.
    """
    message, usable = _usable_changes(reply.output, prepared.blocks, prepared.chunk_refs)
    doc_id = prepared.doc_id

    # FOR SHARE: the doc can't be deleted while its changes are written.
    if (
        session.exec(select(Doc.id).where(Doc.id == doc_id).with_for_update(read=True)).first()
        is None
    ):
        session.rollback()
        raise DocNotFoundError
    if prepared.session_pk is None:
        compose_session = ComposeSession(
            workspace_id=prepared.workspace_id, doc_id=doc_id, user_id=prepared.user_id
        )
        session.add(compose_session)
        session.flush()
        next_position = 0
    else:
        # Locked, so two prompts into one session can't take the same positions.
        found = session.exec(
            select(ComposeSession).where(ComposeSession.id == prepared.session_pk).with_for_update()
        ).first()
        if found is None:
            session.rollback()
            raise ComposeSessionNotFoundError
        compose_session = found
        compose_session.updated_at = func.now()  # type: ignore[assignment]
        last = session.exec(
            select(func.max(ProposedChange.position)).where(
                ProposedChange.session_id == prepared.session_pk
            )
        ).one()
        next_position = 0 if last is None else last + 1

    assert compose_session.id is not None
    changes = [
        ProposedChange(
            session_id=compose_session.id,
            doc_id=doc_id,
            position=next_position + offset,
            kind=item.payload.kind,
            change=item.payload.model_dump(mode="json"),
            summary=item.summary,
            prompt=prepared.prompt,
            # The column holds 64 characters; model ids are far shorter.
            model=reply.model[:64],
            sources=prepared.picked,
            base_revision=prepared.revision,
        )
        for offset, item in enumerate(usable)
    ]
    session.add_all(changes)
    session.commit()
    session.refresh(compose_session)
    for change in changes:
        session.refresh(change)
    doc_public_id = prepared.doc_public_id
    return ComposeResponse(
        session=_session_read(compose_session, doc_public_id),
        message=message,
        changes=[_change_read(c, compose_session.public_id, doc_public_id) for c in changes],
    )


def propose(
    session: Session,
    box: KeyBox,
    make_client: ClaudeClientFactory,
    user_id: int,
    doc: Doc,
    workspace: Workspace,
    body: ComposeRequest,
    transport: httpx.BaseTransport | None = None,
) -> ComposeResponse:
    """Ask Claude for changes to `doc` and store the ones that fit, in one request.

    Raises what prepare(), call() and store() raise: before Claude is called,
    StacksSourceNotFoundError, SourcesTooLongError, ComposeSessionNotFoundError,
    DocTooLongError, KeyNotSavedError or UndecryptableKeyError; ClaudeError if
    Claude fails or proposes nothing usable; DocNotFoundError if the doc was
    deleted meanwhile.
    """
    prepared = prepare(session, box, user_id, doc, workspace, body, transport)
    return store(session, prepared, call(make_client, prepared))


def read_session(session: Session, compose_session: ComposeSession) -> ComposeSessionDetail:
    """A session and all its changes, whatever their status, in order."""
    doc_public_id = session.exec(
        select(Doc.public_id).where(Doc.id == compose_session.doc_id)
    ).one()
    changes = session.exec(
        select(ProposedChange)
        .where(ProposedChange.session_id == compose_session.id)
        .order_by(col(ProposedChange.position))
    ).all()
    return ComposeSessionDetail(
        session=_session_read(compose_session, doc_public_id),
        changes=[_change_read(c, compose_session.public_id, doc_public_id) for c in changes],
    )


_PAYLOAD: TypeAdapter[EditText | InsertBlock | DeleteBlock] = TypeAdapter(ChangePayload)
_BLOCKS: TypeAdapter[list[Any]] = TypeAdapter(Blocks)


def _current_hashes(
    session: Session, workspace_id: int, source_ids: set[str]
) -> dict[str, frozenset[str]]:
    """The content hashes each of these sources has now, by public id.

    Only sources in the doc's own workspace count. A source that was removed
    (or is elsewhere) is left out, so nothing is dropped on its account.
    """
    ids = [uuid.UUID(source_id) for source_id in source_ids]
    rows = session.exec(
        select(StacksSource.public_id, StacksChunk.content_hash)
        .join(StacksChunk, StacksChunk.source_id == StacksSource.id)  # type: ignore[arg-type]
        .where(col(StacksSource.public_id).in_(ids), StacksSource.workspace_id == workspace_id)
    ).all()
    found: dict[str, set[str]] = {}
    for public_id, content_hash in rows:
        found.setdefault(str(public_id), set()).add(content_hash)
    return {source_id: frozenset(hashes) for source_id, hashes in found.items()}


def _applied(
    payload: EditText | InsertBlock | DeleteBlock,
    blocks: list[dict[str, Any]],
    current: Mapping[str, frozenset[str]] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """The doc's blocks with the change applied, and the change as history keeps it.

    An edit adds its chunks after the block's own. With `current` (the hashes
    each source the edit cites has now), it first drops the block's chunks
    from those sources that they no longer have, so an update clears Lens's
    possibly-stale mark. Chunks from other sources, and from sources missing
    from `current`, stay.

    History keeps the change as it was applied: an edit's anchor where its
    quote was found, an insert's block with the id it got, and a delete's
    block as it was, since nothing else keeps a copy for restore.

    Raises ChangeNoLongerFitsError if its block, quote or neighbour is gone,
    or if the result isn't a valid doc.
    """
    index_of = {block["id"]: index for index, block in enumerate(blocks)}
    result = list(blocks)
    applied: dict[str, Any]
    if isinstance(payload, EditText):
        index = index_of.get(str(payload.anchor.block_id))
        if index is None or blocks[index].get("type") != "text":
            raise ChangeNoLongerFitsError
        markdown = blocks[index].get("markdown", "")
        anchor = reanchor(payload.anchor, markdown)
        if anchor is None:
            raise ChangeNoLongerFitsError
        spliced = markdown[: anchor.start] + payload.markdown + markdown[anchor.end :]
        result[index] = {**blocks[index], "markdown": spliced}
        existing = list(blocks[index].get("sources", []))
        if current:
            existing = [item for item in existing if not _outdated(item, current)]
        sources = merged_sources(existing, payload.sources)
        # Set only when there are some, so a block without sources reads as before.
        if sources:
            result[index]["sources"] = sources
        else:
            result[index].pop("sources", None)
        applied = payload.model_copy(update={"anchor": anchor}).model_dump(mode="json")
    elif isinstance(payload, InsertBlock):
        if payload.after_block_id is None:
            at = 0
        elif (after := index_of.get(str(payload.after_block_id))) is None:
            raise ChangeNoLongerFitsError
        else:
            at = after + 1
        block = payload.block
        if str(block.id) in index_of:
            # Ids are never shared; the new block gets its own.
            block = block.model_copy(update={"id": uuid.uuid4()})
        result.insert(at, block.model_dump(mode="json"))
        applied = payload.model_copy(update={"block": block}).model_dump(mode="json")
    else:
        index = index_of.get(str(payload.block_id))
        if index is None:
            raise ChangeNoLongerFitsError
        removed = result.pop(index)
        applied = {**payload.model_dump(mode="json"), "block": removed}
    try:
        valid = _BLOCKS.validate_python(result)
    except ValidationError:
        raise ChangeNoLongerFitsError from None
    return [block.model_dump(mode="json") for block in valid], applied


def _outdated(item: Any, current: Mapping[str, frozenset[str]]) -> bool:
    if not isinstance(item, dict):
        return False
    hashes = current.get(str(item.get("source_id")))
    return hashes is not None and item.get("content_hash") not in hashes


def _decided_read(session: Session, change: ProposedChange, doc: Doc) -> ProposedChangeRead:
    session_public_id = session.exec(
        select(ComposeSession.public_id).where(ComposeSession.id == change.session_id)
    ).one()
    return _change_read(change, session_public_id, doc.public_id)


def _undecided(session: Session, change: ProposedChange) -> None:
    if change.status != "proposed":
        session.rollback()
        raise ChangeAlreadyDecidedError


def accept(
    session: Session, change: ProposedChange, doc: Doc, workspace: Workspace, revision: int
) -> AcceptResponse:
    """Apply a proposed change to the doc and record it in the doc's history.

    `change` must have been loaded FOR UPDATE, so it can't be decided twice at
    once. Raises ChangeAlreadyDecidedError, docs.StaleRevisionError if the doc
    isn't at `revision`, ChangeNoLongerFitsError, or DocNotFoundError. On any
    of them nothing changes. An edit with sources first reads the hashes its
    sources have now (see _applied).
    """
    _undecided(session, change)
    try:
        if doc.revision != revision:
            raise docs.StaleRevisionError
        try:
            payload = _PAYLOAD.validate_python(change.change)
        except ValidationError:
            raise ChangeNoLongerFitsError from None
        current = None
        if isinstance(payload, EditText) and payload.sources:
            assert workspace.id is not None
            cited = {str(item.source_id) for item in payload.sources}
            current = _current_hashes(session, workspace.id, cited)
        blocks, applied = _applied(payload, list(doc.blocks), current)
    except (docs.StaleRevisionError, ChangeNoLongerFitsError):
        session.rollback()
        raise

    assert doc.id is not None and change.id is not None
    doc_id = doc.id
    if not docs.update_if_current(session, doc_id, {"blocks": blocks}, revision):
        session.rollback()
        if session.exec(select(Doc.id).where(Doc.id == doc_id)).first() is None:
            raise DocNotFoundError
        raise docs.StaleRevisionError
    session.add(
        DocVersion(
            doc_id=doc_id,
            revision=revision + 1,
            kind="compose",
            prompt=change.prompt,
            summary=change.summary,
            change=applied,
            proposed_change_id=change.id,
        )
    )
    change.status = "accepted"
    change.decided_at = func.now()  # type: ignore[assignment]
    session.commit()
    session.refresh(doc)
    session.refresh(change)
    return AcceptResponse(
        doc=docs.read_doc(doc, workspace), change=_decided_read(session, change, doc)
    )


def reject(session: Session, change: ProposedChange, doc: Doc) -> ProposedChangeRead:
    """Mark a proposed change rejected. The doc and its history are untouched.

    `change` must have been loaded FOR UPDATE. Raises ChangeAlreadyDecidedError.
    """
    _undecided(session, change)
    change.status = "rejected"
    change.decided_at = func.now()  # type: ignore[assignment]
    session.commit()
    session.refresh(change)
    return _decided_read(session, change, doc)
