"""Search a workspace's Stacks by meaning, for Compose and Ask (SPEC §10, AI search scope).

The query is embedded with Voyage AI as a query and compared with the
indexed chunks of one workspace by cosine distance. The chunk-id tie-break
keeps Postgres off the HNSW index, so the ranking is exact over the
workspace's chunks (backend/README.md, Stacks search). Only vectors made with
the current embedding model count. Search never looks outside the workspace
it's given.

Search only adds to what the user picked, so it never fails the caller:
with no VOYAGE_API_KEY, a Voyage failure, a query Voyage can't take or
nothing indexed, it finds nothing. No transaction stays open while Voyage
works, and the query is never logged: only counts and error class names.
"""

import logging
import uuid
from collections.abc import Collection
from dataclasses import dataclass

import httpx
from sqlalchemy import ColumnElement, exists
from sqlmodel import Session, col, select

from ..db.models import StacksChunk, StacksSource
from .stacks_embeddings import MAX_TEXT_LENGTH, MODEL, EmbeddingError, embed

logger = logging.getLogger(__name__)

# How many chunks one search adds to a request.
SEARCH_LIMIT = 8
# Seconds to wait for Voyage: Compose and Ask don't start until search ends.
SEARCH_TIMEOUT = 10.0


@dataclass(frozen=True)
class Found:
    """A chunk search found. Its text is its source's text[start:end], in code points."""

    chunk_id: uuid.UUID
    source_id: uuid.UUID
    source_title: str
    text: str
    start: int
    end: int
    content_hash: str
    # The source's own hash, as a proposed change records its sources.
    source_content_hash: str


def _searchable(
    workspace_id: int, exclude_source_ids: Collection[int]
) -> list[ColumnElement[bool]]:
    """Chunks with a current-model vector in the workspace, outside the excluded sources."""
    conditions: list[ColumnElement[bool]] = [
        StacksSource.workspace_id == workspace_id,
        col(StacksChunk.embedding).is_not(None),
        StacksChunk.embedding_model == MODEL,
    ]
    if exclude_source_ids:
        conditions.append(col(StacksSource.id).not_in(list(exclude_source_ids)))
    return conditions


def search(
    session: Session,
    workspace_id: int,
    query: str,
    *,
    exclude_source_ids: Collection[int],
    transport: httpx.BaseTransport | None = None,
) -> list[Found]:
    """The chunks closest to `query` in the workspace, closest first, at most SEARCH_LIMIT.

    Sources in exclude_source_ids (database ids) are skipped. Ends the read
    before Voyage is called and after the search, so the caller's session
    holds no transaction when this returns.
    """
    text = query.strip()[:MAX_TEXT_LENGTH]
    if not text.strip():
        return []
    conditions = _searchable(workspace_id, exclude_source_ids)
    anything = session.exec(
        select(
            exists().where(StacksChunk.source_id == StacksSource.id, *conditions).correlate(None)
        )
    ).one()
    session.rollback()
    if not anything:
        return []

    try:
        [vector] = embed([text], input_type="query", transport=transport, timeout=SEARCH_TIMEOUT)
    except (EmbeddingError, ValueError) as error:
        # The class only: the query and Voyage's answer stay out of the logs.
        logger.warning("Stacks search skipped: %s", type(error).__name__)
        return []

    rows = session.exec(
        select(
            StacksChunk,
            StacksSource.public_id,
            StacksSource.title,
            StacksSource.content_hash,
        )
        .join(StacksSource, col(StacksSource.id) == StacksChunk.source_id)
        .where(*conditions)
        .order_by(
            StacksChunk.embedding.cosine_distance(vector),  # type: ignore[union-attr]
            col(StacksChunk.id),
        )
        .limit(SEARCH_LIMIT)
    ).all()
    found = [
        Found(
            chunk_id=chunk.public_id,
            source_id=source_public_id,
            source_title=title,
            text=chunk.text,
            start=chunk.start,
            end=chunk.end,
            content_hash=chunk.content_hash,
            source_content_hash=source_hash,
        )
        for chunk, source_public_id, title, source_hash in rows
    ]
    session.rollback()
    logger.info("Stacks search found %d chunks", len(found))
    return found
