"""Make anchors in text blocks and find them again after edits (SPEC §10).

Re-finding is exact: a quote that was rewritten, even slightly, is not looked
for fuzzily, and its anchor is orphaned (SPEC §3). Offsets are code points.

Finding again, in order:

1. If the quote is still at its old offsets, keep them.
2. Otherwise look at every exact occurrence of the quote, overlapping ones
   included. None means orphaned.
3. Prefer the occurrence whose surrounding text matches the stored prefix
   (read backwards) and suffix (read forwards) for the most characters.
4. On a tie, prefer the one nearest the old start, then the earliest.

The result has the new offsets and fresh prefix and suffix. Scoring costs
O(occurrences × 32) on top of searching the markdown for the quote.
"""

import uuid
from collections.abc import Iterable, Iterator

from app.schemas.anchors import CONTEXT_LENGTH, MAX_QUOTE, TextAnchor
from app.schemas.docs import ImageBlock, TextBlock, WidgetBlock


class AnchorRangeError(ValueError):
    """The range can't be anchored: empty, only whitespace, too long or outside the text."""


def anchor_at(block_id: uuid.UUID, markdown: str, start: int, end: int) -> TextAnchor:
    """Anchor `markdown[start:end]`, with `start` and `end` in code points."""
    if not 0 <= start < end <= len(markdown):
        raise AnchorRangeError("Choose some text inside the block.")
    if end - start > MAX_QUOTE:
        raise AnchorRangeError(f"Choose at most {MAX_QUOTE} characters.")
    if not markdown[start:end].strip():
        raise AnchorRangeError("Choose some text, not only spaces or line breaks.")
    return _anchor(block_id, markdown, start, end)


def reanchor(anchor: TextAnchor, markdown: str) -> TextAnchor | None:
    """Find the anchor's quote in the block's new markdown, or None if it's gone."""
    quote = anchor.quote
    if markdown[anchor.start : anchor.end] == quote:
        return _anchor(anchor.block_id, markdown, anchor.start, anchor.end)

    def rank(start: int) -> tuple[int, int, int]:
        end = start + len(quote)
        before = markdown[max(0, start - CONTEXT_LENGTH) : start]
        context = _shared_suffix(before, anchor.prefix) + _shared_prefix(
            markdown[end : end + CONTEXT_LENGTH], anchor.suffix
        )
        return (-context, abs(start - anchor.start), start)

    best = min(_occurrences(markdown, quote), key=rank, default=None)
    if best is None:
        return None
    return _anchor(anchor.block_id, markdown, best, best + len(quote))


def reanchor_in_blocks(
    anchor: TextAnchor, blocks: Iterable[TextBlock | ImageBlock | WidgetBlock]
) -> TextAnchor | None:
    """Re-find the anchor in its block. None if the block is gone or isn't text."""
    for block in blocks:
        if block.id == anchor.block_id:
            return reanchor(anchor, block.markdown) if isinstance(block, TextBlock) else None
    return None


def _anchor(block_id: uuid.UUID, markdown: str, start: int, end: int) -> TextAnchor:
    return TextAnchor(
        block_id=block_id,
        start=start,
        end=end,
        quote=markdown[start:end],
        prefix=markdown[max(0, start - CONTEXT_LENGTH) : start],
        suffix=markdown[end : end + CONTEXT_LENGTH],
    )


def _occurrences(text: str, quote: str) -> Iterator[int]:
    start = text.find(quote)
    while start != -1:
        yield start
        start = text.find(quote, start + 1)


def _shared_prefix(text: str, context: str) -> int:
    """How many characters `text` and `context` share from their starts."""
    count = 0
    for a, b in zip(text, context, strict=False):
        if a != b:
            break
        count += 1
    return count


def _shared_suffix(text: str, context: str) -> int:
    """How many characters `text` and `context` share from their ends."""
    return _shared_prefix(text[::-1], context[::-1])
