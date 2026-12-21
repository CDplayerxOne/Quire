"""Embedding a Stacks source's chunks so they can be searched later (SPEC §2, Stacks).

index_source runs as a background task after a source is added, its text
changes, or someone asks to index it again. It embeds only chunks without a
vector from the current model, commits after each batch so a retry only
redoes what's left, and never holds a transaction open during a Voyage call.
"""

import logging
from typing import Any

import httpx
from sqlalchemy import func, or_, update
from sqlmodel import Session, col, select

from ..db.database import engine
from ..db.models import StacksChunk, StacksSource
from .stacks_embeddings import MAX_BATCH, MODEL, EmbeddingError, EmbeddingsNotConfigured, embed

logger = logging.getLogger(__name__)

# Shown to users as the source's index_error. Fixed copy: never exception or provider text.
NOT_CONFIGURED = (
    "Indexing isn't set up on this server yet, so this source can't be searched."
    " It's saved; choose Index again later."
)
FAILED = "Couldn't index this source. Choose Index again in a few minutes."


def get_embedding_transport() -> httpx.BaseTransport | None:
    """The HTTP transport for Voyage. None means the network; tests override this dependency."""
    return None


def _needs_vector() -> Any:
    return or_(
        col(StacksChunk.embedding).is_(None),
        col(StacksChunk.embedding_model).is_(None),
        col(StacksChunk.embedding_model) != MODEL,
    )


def _finish(source_id: int, start_hash: str, error: str | None) -> None:
    """Record the outcome, unless the text changed meanwhile: then a newer task owns it.

    A failure only replaces pending. When Index again runs twice for the same
    text, the slower task's failure mustn't hide the other's success.
    """
    condition = [col(StacksSource.id) == source_id, col(StacksSource.content_hash) == start_hash]
    values: dict[str, Any]
    if error is None:
        values = {"index_status": "indexed", "index_error": None, "indexed_at": func.now()}
    else:
        values = {"index_status": "failed", "index_error": error}
        condition.append(col(StacksSource.index_status) == "pending")
    with Session(engine) as session:
        session.execute(update(StacksSource).where(*condition).values(**values))
        session.commit()


def index_source(source_id: int, transport: httpx.BaseTransport | None = None) -> None:
    error: str | None = None
    with Session(engine) as session:
        start_hash = session.exec(
            select(StacksSource.content_hash).where(StacksSource.id == source_id)
        ).first()
        if start_hash is None:
            return
        try:
            if _embed_missing(session, source_id, transport) > 0:
                error = FAILED
        except Exception as failure:  # Anything uncaught would leave the source pending.
            session.rollback()
            # The class only: messages could carry provider or source text.
            expected = isinstance(failure, (EmbeddingError, ValueError))
            (logger.warning if expected else logger.error)(
                "Stacks source %s not indexed: %s", source_id, type(failure).__name__
            )
            error = NOT_CONFIGURED if isinstance(failure, EmbeddingsNotConfigured) else FAILED
    # Outside the except block, so a failure here doesn't chain the error's message.
    _finish(source_id, start_hash, error)


def _embed_missing(session: Session, source_id: int, transport: httpx.BaseTransport | None) -> int:
    """Embed the source's chunks that need a vector; return how many still need one."""
    todo = session.exec(
        select(StacksChunk.id, StacksChunk.content_hash, StacksChunk.text)
        .where(StacksChunk.source_id == source_id, _needs_vector())
        .order_by(col(StacksChunk.position))
    ).all()
    session.rollback()  # End the read before any HTTP call.

    for first in range(0, len(todo), MAX_BATCH):
        batch = todo[first : first + MAX_BATCH]
        vectors = embed([row.text for row in batch], input_type="document", transport=transport)
        for row, vector in zip(batch, vectors, strict=True):
            # A chunk deleted or re-chunked meanwhile matches nothing and is skipped.
            session.execute(
                update(StacksChunk)
                .where(
                    col(StacksChunk.id) == row.id,
                    col(StacksChunk.content_hash) == row.content_hash,
                )
                .values(embedding=vector, embedding_model=MODEL)
            )
        session.commit()

    remaining = session.exec(
        select(func.count(col(StacksChunk.id))).where(
            StacksChunk.source_id == source_id, _needs_vector()
        )
    ).one()
    session.rollback()
    return remaining
