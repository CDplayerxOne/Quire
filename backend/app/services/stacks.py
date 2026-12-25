"""Adding, reading, replacing and deleting Stacks sources. Access checks are the caller's."""

import hashlib
import uuid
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
            "index_status": source.index_status,
            "index_error": source.index_error,
            "indexed_at": source.indexed_at,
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
        select(
            col(StacksSource.public_id).label("id"),
            StacksSource.kind,
            StacksSource.title,
            StacksSource.content_hash,
            chunk_count.label("chunk_count"),
            StacksSource.created_at,
            StacksSource.updated_at,
            StacksSource.index_status,
            StacksSource.index_error,
            StacksSource.indexed_at,
        )
        .where(StacksSource.workspace_id == workspace.id)
        .order_by(col(StacksSource.updated_at).desc(), col(StacksSource.id).desc())
    ).mappings()
    return [StacksSourceSummary.model_validate(row) for row in rows]


def add_source(
    session: Session, workspace: Workspace, body: StacksSourceCreate
) -> StacksSourceRead:
    return save_source(
        session,
        workspace,
        StacksSource(
            workspace_id=workspace.id,
            kind=body.kind,
            title=body.title,
            text=body.text,
            content_hash=_sha256(body.text),
        ),
    )


def save_source(session: Session, workspace: Workspace, source: StacksSource) -> StacksSourceRead:
    session.add(source)
    session.flush()
    session.add_all(_new_chunk(source, span) for span in split_into_chunks(source.text))
    session.flush()
    result = read_source(session, source, workspace)
    session.commit()
    return result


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
    changed = False
    if body.title is not None and body.title != source.title:
        source.title = body.title
        changed = True
    if body.text is not None and body.text != source.text:
        source.text = body.text
        source.content_hash = _sha256(body.text)
        _rechunk(session, source)
        # Kept chunks keep their vectors; the caller indexes the new ones.
        source.index_status = "pending"
        source.index_error = None
        changed = True
    if changed:
        source.updated_at = func.now()  # type: ignore[assignment]
        session.add(source)
        session.flush()
    # Materialize the response before releasing the row lock, even for a no-op.
    result = read_source(session, source, workspace)
    session.commit()
    return result


def internal_id(session: Session, public_id: uuid.UUID) -> int:
    """The row id a background task needs, for a source the caller just created."""
    return session.exec(select(StacksSource.id).where(StacksSource.public_id == public_id)).one()


def mark_pending(session: Session, source: StacksSource, workspace: Workspace) -> StacksSourceRead:
    """Before indexing again: the caller schedules the task."""
    source.index_status = "pending"
    source.index_error = None
    session.add(source)
    session.flush()
    result = read_source(session, source, workspace)
    session.commit()
    return result


def delete_source(session: Session, source: StacksSource) -> None:
    # The database deletes its chunks.
    session.delete(source)
    session.commit()
