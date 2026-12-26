"""How Ask turns Claude's cited text blocks into segments and citations (no database).

Citations are untrusted model output: each one is checked against the picked
sources as they were sent, and the excerpt shown is our own source text.
"""

import logging
import uuid
from typing import Any

import pytest
from anthropic.types.beta import (
    BetaCitationCharLocation,
    BetaCitationContentBlockLocation,
    BetaTextBlock,
)

from app.services.ask import AskChunk, AskSource, cited_answer

FIRST = "Stacks holds the sources you add."
SECOND = "Each source is split into chunks."
THIRD = "Ask cites the chunks it used."
TEXT_A = f"{FIRST}\n\n{SECOND}\n\n{THIRD}"
TEXT_B = "Compose proposes changes."

A = uuid.UUID("10000000-0000-4000-8000-000000000001")
B = uuid.UUID("20000000-0000-4000-8000-000000000002")
A0, A1, A2 = (uuid.UUID(f"a0000000-0000-4000-8000-00000000000{n}") for n in range(3))
B0 = uuid.UUID("b0000000-0000-4000-8000-000000000000")


def chunks_of(text: str, ids: list[uuid.UUID]) -> tuple[AskChunk, ...]:
    out = []
    start = 0
    for chunk_id, part in zip(ids, text.split("\n\n"), strict=True):
        start = text.index(part, start)
        out.append(AskChunk(id=chunk_id, start=start, end=start + len(part)))
        start += len(part)
    return tuple(out)


SOURCES = (
    AskSource(id=A, title="Stacks notes", text=TEXT_A, chunks=chunks_of(TEXT_A, [A0, A1, A2])),
    AskSource(id=B, title="Compose notes", text=TEXT_B, chunks=chunks_of(TEXT_B, [B0])),
)


def cite(document: int, start: int, end: int, cited: str = "model's words") -> Any:
    return BetaCitationContentBlockLocation(
        type="content_block_location",
        cited_text=cited,
        document_index=document,
        document_title="whatever the model says",
        start_block_index=start,
        end_block_index=end,
    )


def text(value: str, *citations: Any) -> BetaTextBlock:
    return BetaTextBlock(type="text", text=value, citations=list(citations) or None)


def test_maps_a_block_range_to_its_chunk_ids_and_source_offsets() -> None:
    answer = cited_answer([text("Plain. "), text("Cited.", cite(0, 1, 3))], SOURCES, "m")

    assert [s.model_dump() for s in answer.segments] == [
        {"text": "Plain. ", "citations": []},
        {"text": "Cited.", "citations": [0]},
    ]
    [citation] = answer.citations
    assert citation.source_id == A
    assert citation.source_title == "Stacks notes"
    assert citation.chunk_ids == [A1, A2]
    assert citation.start == TEXT_A.index(SECOND)
    assert citation.end == len(TEXT_A)
    assert answer.model == "m"


def test_the_end_block_index_is_exclusive() -> None:
    # The API docs: "Content block indices are 0-indexed with exclusive end
    # indices", so a single-block citation has end = start + 1.
    answer = cited_answer([text("One.", cite(0, 0, 1))], SOURCES, "m")

    assert answer.citations[0].chunk_ids == [A0]
    assert answer.citations[0].excerpt == FIRST


@pytest.mark.parametrize(
    "citation",
    [cite(2, 0, 1), cite(-1, 0, 1), cite(0, 0, 4), cite(0, -1, 1), cite(0, 1, 1), cite(0, 2, 1)],
    ids=[
        "document-past-end",
        "negative-document",
        "block-past-end",
        "negative-block",
        "empty",
        "reversed",
    ],
)
def test_drops_citations_with_an_out_of_range_document_or_block(citation: Any) -> None:
    answer = cited_answer([text("Claim.", citation)], SOURCES, "m")

    assert answer.citations == []
    assert [s.model_dump() for s in answer.segments] == [{"text": "Claim.", "citations": []}]


def test_ignores_other_citation_types() -> None:
    char = BetaCitationCharLocation(
        type="char_location",
        cited_text="x",
        document_index=0,
        document_title=None,
        start_char_index=0,
        end_char_index=1,
    )

    answer = cited_answer([text("Claim.", char)], SOURCES, "m")

    assert answer.citations == []


def test_deduplicates_repeated_citations() -> None:
    answer = cited_answer(
        [
            text("First.", cite(1, 0, 1), cite(1, 0, 1, "again")),
            text(" Second.", cite(0, 0, 1), cite(1, 0, 1)),
        ],
        SOURCES,
        "m",
    )

    assert [(c.source_id, c.chunk_ids) for c in answer.citations] == [(B, [B0]), (A, [A0])]
    assert [s.citations for s in answer.segments] == [[0], [1, 0]]


def test_the_excerpt_comes_from_the_source_text_not_cited_text() -> None:
    answer = cited_answer([text("Claim.", cite(1, 0, 1, "<script>forged</script>"))], SOURCES, "m")

    assert answer.citations[0].excerpt == TEXT_B


def test_cuts_long_excerpts_at_600_code_points() -> None:
    # Emoji are one code point each but two UTF-16 units: the cut counts code points.
    long_text = "😀" * 700
    source = AskSource(
        id=A, title="Emoji", text=long_text, chunks=(AskChunk(id=A0, start=0, end=700),)
    )

    answer = cited_answer([text("Claim.", cite(0, 0, 1))], (source,), "m")

    assert answer.citations[0].excerpt == "😀" * 600 + "…"
    assert answer.citations[0].end == 700


def test_drops_empty_segments_and_logs_only_a_count(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="app")

    answer = cited_answer(
        [text(""), text("Kept.", cite(5, 0, 1, "secret cited words"))], SOURCES, "m"
    )

    assert [s.text for s in answer.segments] == ["Kept."]
    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert "1" in logged
    assert "secret cited words" not in logged and "Kept." not in logged


def test_citations_on_an_empty_text_block_are_not_kept() -> None:
    # No segment could point at them, so they'd be citations nothing cites.
    answer = cited_answer([text("", cite(0, 0, 1)), text("Kept.")], SOURCES, "m")

    assert answer.citations == []
    assert [s.model_dump() for s in answer.segments] == [{"text": "Kept.", "citations": []}]


def test_non_text_blocks_are_skipped() -> None:
    thinking: Any = type("Block", (), {"type": "thinking"})()

    answer = cited_answer([thinking, text("Answer.")], SOURCES, "m")

    assert [s.text for s in answer.segments] == ["Answer."]
