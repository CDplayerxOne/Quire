"""Adding, reading, replacing and deleting Stacks sources. Access checks are the caller's."""

import hashlib
from collections import defaultdict, deque

from sqlalchemy import func
from sqlmodel import Session, col, select

from ..db.models import StacksChunk, StacksSource, Workspace
from ..schemas.stacks import (
    StacksChunkRead,
    StacksSourceCreate,
    StacksSourceRead,
    StacksSourceSummary,
    StacksSourceUpdate,
)
from .stacks_chunks import ChunkSpan, split_into_chunks
from .workspace_access import StacksSourceNotFoundError


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _chunks(session: Session, source: StacksSource) -> list[StacksChunk]:
    return list(
        session.exec(
            select(StacksChunk)
            .where(StacksChunk.source_id == source.id)
            .order_by(col(StacksChunk.position))
        ).all()
    )


def _new_chunk(source: StacksSource, span: ChunkSpan) -> StacksChunk:
    assert source.id is not None
    return StacksChunk(
        source_id=source.id,
        position=span.position,
        start=span.start,
        end=span.end,
        text=span.text,
        content_hash=span.content_hash,
    )


def _read(
    source: StacksSource, workspace: Workspace, chunks: list[StacksChunk]
) -> StacksSourceRead:
    return StacksSourceRead.model_validate(
        {
            "id": source.public_id,
            "workspace_id": workspace.public_id,
            "kind": source.kind,
            "title": source.title,
            "text": source.text,
            "content_hash": source.content_hash,
            "chunk_count": len(chunks),
            "chunks": [
                StacksChunkRead(
                    id=chunk.public_id,
                    position=chunk.position,
                    start=chunk.start,
                    end=chunk.end,
                    content_hash=chunk.content_hash,
                )
                for chunk in chunks
            ],
            "created_at": source.created_at,
            "updated_at": source.updated_at,
        }
    )


def list_sources(session: Session, workspace: Workspace) -> list[StacksSourceSummary]:
    chunk_count = (
        select(func.count(col(StacksChunk.id)))
        .where(StacksChunk.source_id == StacksSource.id)
        .correlate(StacksSource)
        .scalar_subquery()
    )
    rows = session.exec(
        select(StacksSource, chunk_count)
        .where(StacksSource.workspace_id == workspace.id)
        .order_by(col(StacksSource.updated_at).desc(), col(StacksSource.id).desc())
    ).all()
    return [
        StacksSourceSummary(
            id=source.public_id,
            kind=source.kind,
            title=source.title,
            content_hash=source.content_hash,
            chunk_count=count,
            created_at=source.created_at,  # type: ignore[arg-type]
            updated_at=source.updated_at,  # type: ignore[arg-type]
        )
        for source, count in rows
    ]


def add_source(
    session: Session, workspace: Workspace, body: StacksSourceCreate
) -> StacksSourceRead:
    assert workspace.id is not None
    source = StacksSource(
        workspace_id=workspace.id,
        kind=body.kind,
        title=body.title,
        text=body.text,
        content_hash=_sha256(body.text),
    )
    session.add(source)
    session.flush()
    session.add_all(_new_chunk(source, span) for span in split_into_chunks(body.text))
    session.commit()
    session.refresh(source)
    return _read(source, workspace, _chunks(session, source))


def read_source(session: Session, source: StacksSource, workspace: Workspace) -> StacksSourceRead:
    return _read(source, workspace, _chunks(session, source))


def _rechunk(session: Session, source: StacksSource) -> None:
    """Brings the chunk rows in line with source.text, keeping unchanged ones.

    A row whose hash matches a new chunk keeps its id (and, later, its
    vector) and only moves. Equal hashes are matched one for one, in order.
    """
    unused: defaultdict[str, deque[StacksChunk]] = defaultdict(deque)
    for chunk in _chunks(session, source):
        unused[chunk.content_hash].append(chunk)

    kept: list[tuple[StacksChunk, ChunkSpan]] = []
    added: list[ChunkSpan] = []
    for span in split_into_chunks(source.text):
        if unused[span.content_hash]:
            kept.append((unused[span.content_hash].popleft(), span))
        else:
            added.append(span)

    for leftovers in unused.values():
        for chunk in leftovers:
            session.delete(chunk)
    session.flush()

    # Postgres checks the (source_id, position) unique constraint row by row,
    # so moving chunk A to B's old position before B moves would fail. Park
    # the rows that move at distinct negative positions first; a deferrable
    # constraint would do too, but this keeps the schema plain.
    moving = [(chunk, span) for chunk, span in kept if chunk.position != span.position]
    for chunk, _ in moving:
        chunk.position = -1 - chunk.position
    session.flush()
    for chunk, span in kept:
        chunk.position, chunk.start, chunk.end = span.position, span.start, span.end
    session.add_all(_new_chunk(source, span) for span in added)
    session.flush()


def update_source(
    session: Session, source: StacksSource, workspace: Workspace, body: StacksSourceUpdate
) -> StacksSourceRead:
    # Lock the row, so two edits of one source re-chunk one after the other.
    locked = session.exec(
        select(StacksSource)
        .where(StacksSource.id == source.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if locked is None:
        raise StacksSourceNotFoundError

    changed = False
    if body.title is not None and body.title != locked.title:
        locked.title = body.title
        changed = True
    if body.text is not None and body.text != locked.text:
        locked.text = body.text
        locked.content_hash = _sha256(body.text)
        _rechunk(session, locked)
        changed = True
    if changed:
        locked.updated_at = func.now()  # type: ignore[assignment]
        session.add(locked)
        session.commit()
        session.refresh(locked)
    else:
        session.rollback()
    return _read(locked, workspace, _chunks(session, locked))


def delete_source(session: Session, source: StacksSource) -> None:
    # The database deletes its chunks.
    session.delete(source)
    session.commit()
