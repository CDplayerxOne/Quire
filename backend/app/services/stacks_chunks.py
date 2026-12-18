"""Splitting a Stacks source's text into chunks with stable boundaries.

Built content records the hashes of the chunks it came from, and a changed
hash marks that content as possibly stale (SPEC §10, staleness). So a chunk's
boundaries should only move near an edit:

1. Lines group into paragraphs at blank lines, except inside ``` or ~~~
   fences: a fence is one paragraph, blank lines and all.
2. A markdown heading line (`#` to `######` then a space, outside fences)
   starts a new section. Chunks never cross sections, so an edit only moves
   boundaries inside its own section.
3. Within a section, paragraphs are packed greedily into chunks of at most
   MAX_CHUNK_CHARS code points, with no overlap.
4. A paragraph longer than that is cut at the last whitespace before the
   limit, or at the limit when there's none.
5. A chunk's span leaves out whitespace at its edges, so blank lines between
   chunks don't change hashes. (Blank lines inside a chunk are its content.)
6. Its hash is the sha256 of its text in UTF-8.

Offsets are Unicode code points (Python str indexes) into the normalized text.

Changing any of these rules changes hashes, and every doc built from an
existing source would be flagged as possibly stale. tests/fixtures/stacks/
chunking.json pins them; only change it on purpose.
"""

import hashlib
import re
import unicodedata
from dataclasses import dataclass

MAX_CHUNK_CHARS = 2_000

_HEADING = re.compile(r"#{1,6} ")
_FENCE_OPEN = re.compile(r" {0,3}(`{3,}|~{3,})")


@dataclass(frozen=True)
class ChunkSpan:
    position: int
    start: int
    end: int
    text: str
    content_hash: str


@dataclass
class _Paragraph:
    start: int
    end: int
    starts_section: bool


def normalize_source_text(text: str) -> str:
    """One newline style, NFC, no trailing whitespace at the very end."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return unicodedata.normalize("NFC", text).rstrip()


def _is_fence_close(line: str, fence: str) -> bool:
    stripped = line.strip()
    return (
        len(line) - len(line.lstrip(" ")) <= 3
        and len(stripped) >= len(fence)
        and set(stripped) == {fence[0]}
    )


def _trimmed(text: str, start: int, end: int) -> tuple[int, int]:
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


def _paragraphs(text: str) -> list[_Paragraph]:
    paragraphs: list[_Paragraph] = []
    start: int | None = None  # where the open paragraph starts
    starts_section = False
    fence: str | None = None
    offset = 0

    def close(end: int) -> None:
        nonlocal start, starts_section
        if start is not None:
            span = _trimmed(text, start, end)
            if span[0] < span[1]:
                paragraphs.append(_Paragraph(span[0], span[1], starts_section))
                starts_section = False
        start = None

    for line in text.split("\n"):
        line_start, line_end = offset, offset + len(line)
        offset = line_end + 1
        if fence is not None:
            if _is_fence_close(line, fence):
                fence = None
                close(line_end)
            continue
        if not line.strip():
            close(line_start)
            continue
        opening = _FENCE_OPEN.match(line)
        if _HEADING.match(line):
            close(line_start)
            starts_section = True
        elif opening:
            close(line_start)
            fence = opening.group(1)
        if start is None:
            start = line_start
    close(len(text))
    return paragraphs


def _pieces(text: str, start: int, end: int) -> list[tuple[int, int]]:
    """Cuts one paragraph into spans of at most MAX_CHUNK_CHARS."""
    pieces: list[tuple[int, int]] = []
    while end - start > MAX_CHUNK_CHARS:
        limit = start + MAX_CHUNK_CHARS
        cut = limit
        # The last whitespace that still leaves a piece within the limit.
        for index in range(limit, start, -1):
            if text[index].isspace():
                cut = index
                break
        piece = _trimmed(text, start, cut)
        pieces.append(piece)
        start, end = _trimmed(text, cut, end)
    pieces.append((start, end))
    return pieces


def split_into_chunks(text: str) -> list[ChunkSpan]:
    """Chunks of normalized text (see normalize_source_text), in order."""
    spans: list[tuple[int, int]] = []
    current: tuple[int, int] | None = None
    for paragraph in _paragraphs(text):
        if current is not None and (
            paragraph.starts_section or paragraph.end - current[0] > MAX_CHUNK_CHARS
        ):
            spans.append(current)
            current = None
        if current is not None:
            current = (current[0], paragraph.end)
            continue
        *whole, last = _pieces(text, paragraph.start, paragraph.end)
        spans.extend(whole)
        current = last
    if current is not None:
        spans.append(current)

    return [
        ChunkSpan(
            position=position,
            start=start,
            end=end,
            text=text[start:end],
            content_hash=hashlib.sha256(text[start:end].encode("utf-8")).hexdigest(),
        )
        for position, (start, end) in enumerate(spans)
    ]
