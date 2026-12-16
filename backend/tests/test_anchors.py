"""Anchors: a quoted range of a text block, found again after the block changes.

The re-find cases live in tests/fixtures/anchors/cases.json so a TypeScript
port can be held to the same behaviour.
"""

import json
import random
import time
import uuid
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.anchors import CONTEXT_LENGTH, MAX_QUOTE, TextAnchor
from app.schemas.docs import MAX_MARKDOWN, ImageBlock, TextBlock, WidgetBlock
from app.services.anchors import (
    AnchorRangeError,
    anchor_at,
    reanchor,
    reanchor_in_blocks,
)

BLOCK_ID = uuid.UUID("00000000-0000-4000-8000-000000000001")
_CASE_FILE = json.loads(
    (Path(__file__).parent / "fixtures" / "anchors" / "cases.json").read_text(encoding="utf-8")
)
ANCHOR_AT_CASES = _CASE_FILE["anchor_at"]
CASES = _CASE_FILE["reanchor"]


def anchor(**fields: Any) -> TextAnchor:
    return TextAnchor.model_validate({"block_id": str(BLOCK_ID), **fields})


def test_anchor_at_captures_quote_and_context() -> None:
    markdown = "Some intro. The quick brown fox jumps over the lazy dog. Then more."

    result = anchor_at(BLOCK_ID, markdown, 16, 31)

    assert result == TextAnchor(
        block_id=BLOCK_ID,
        start=16,
        end=31,
        quote="quick brown fox",
        prefix="Some intro. The ",
        suffix=" jumps over the lazy dog. Then m",
    )
    assert len(result.suffix) == CONTEXT_LENGTH


def test_anchor_at_context_is_short_at_block_edges() -> None:
    long_tail = "x" * 50

    at_start = anchor_at(BLOCK_ID, "cat " + long_tail, 0, 3)
    at_end = anchor_at(BLOCK_ID, long_tail + " cat", 51, 54)
    whole = anchor_at(BLOCK_ID, "cat", 0, 3)

    assert (at_start.prefix, at_start.suffix) == ("", " " + "x" * 31)
    assert (at_end.prefix, at_end.suffix) == ("x" * 31 + " ", "")
    assert (whole.prefix, whole.suffix) == ("", "")


@pytest.mark.parametrize(
    ("markdown", "start", "end"),
    [
        pytest.param("the cat", 4, 4, id="empty"),
        pytest.param("the  \n\t cat", 3, 8, id="whitespace"),
        pytest.param("the cat", -1, 3, id="negative"),
        pytest.param("the cat", 4, 8, id="past_end"),
        pytest.param("the cat", 7, 4, id="reversed"),
        pytest.param("x" * (MAX_QUOTE + 1), 0, MAX_QUOTE + 1, id="too_long"),
    ],
)
def test_anchor_at_refuses_bad_ranges(markdown: str, start: int, end: int) -> None:
    with pytest.raises(AnchorRangeError):
        anchor_at(BLOCK_ID, markdown, start, end)


@pytest.mark.parametrize("case", ANCHOR_AT_CASES, ids=[case["name"] for case in ANCHOR_AT_CASES])
def test_anchor_at_cases(case: dict[str, Any]) -> None:
    if case["expected"] is None:
        with pytest.raises(AnchorRangeError):
            anchor_at(BLOCK_ID, case["markdown"], case["start"], case["end"])
    else:
        result = anchor_at(BLOCK_ID, case["markdown"], case["start"], case["end"])
        assert result == anchor(start=case["start"], end=case["end"], **case["expected"])


def test_anchor_at_accepts_the_longest_quote() -> None:
    result = anchor_at(BLOCK_ID, "x" * MAX_QUOTE, 0, MAX_QUOTE)

    assert len(result.quote) == MAX_QUOTE


def test_offsets_count_code_points() -> None:
    # A thumbs-up with a skin tone is two code points (four UTF-16 units), and
    # "e" plus a combining acute accent is two code points that render as one.
    markdown = "👍🏽 é cat"

    result = anchor_at(BLOCK_ID, markdown, 6, 9)

    assert result.quote == "cat"
    assert result.prefix == "👍🏽 é "


def test_text_anchor_refuses_mismatched_length_extra_fields_and_nul() -> None:
    good = {"start": 4, "end": 7, "quote": "cat", "prefix": "the ", "suffix": ""}
    assert anchor(**good).quote == "cat"

    bad = [
        {**good, "end": 8},
        {**good, "start": 7},
        {**good, "start": -1, "end": 2},
        {**good, "quote": ""},
        {**good, "quote": " \n ", "start": 4, "end": 7},
        {**good, "quote": "c\x00t"},
        {**good, "prefix": "th\x00 "},
        {**good, "suffix": "\x00"},
        {**good, "prefix": "x" * (CONTEXT_LENGTH + 1)},
        {**good, "suffix": "x" * (CONTEXT_LENGTH + 1)},
        {**good, "orphaned": True},
        # Offsets must be JSON integers, not strings, floats or booleans that
        # happen to convert.
        {**good, "start": "4"},
        {**good, "end": 7.0},
        {**good, "start": True, "end": 4, "quote": "cat"},
    ]
    for fields in bad:
        with pytest.raises(ValidationError):
            anchor(**fields)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_reanchor_cases(case: dict[str, Any]) -> None:
    stored = anchor(**case["anchor"])

    result = reanchor(stored, case["markdown"])

    if case["expected"] is None:
        assert result is None
    else:
        assert result == anchor(quote=stored.quote, **case["expected"])


def test_reanchor_refreshes_context_after_a_move() -> None:
    stored = anchor_at(BLOCK_ID, "Intro. The key idea is here. Outro.", 11, 19)
    assert stored.quote == "key idea"

    result = reanchor(stored, "New opening line. Outro. Then: the key idea, moved.")

    assert result is not None
    assert (result.start, result.end, result.quote) == (35, 43, "key idea")
    assert result.prefix == "New opening line. Outro. Then: the "[-CONTEXT_LENGTH:]
    assert result.suffix == ", moved."
    assert result.block_id == BLOCK_ID


def test_reanchor_in_blocks_orphans_when_block_is_deleted_or_not_text() -> None:
    text = TextBlock(id=BLOCK_ID, type="text", markdown="the cat sat")
    stored = anchor_at(BLOCK_ID, text.markdown, 4, 7)
    other_text = TextBlock(type="text", markdown="the cat sat")
    image = ImageBlock(id=BLOCK_ID, type="image", src="https://example.com/a.png")
    widget = WidgetBlock(id=BLOCK_ID, type="widget", widget="quiz")
    edited = TextBlock(id=BLOCK_ID, type="text", markdown="so the cat sat")

    assert reanchor_in_blocks(stored, [other_text, edited]) == anchor_at(
        BLOCK_ID, edited.markdown, 7, 10
    )
    assert reanchor_in_blocks(stored, [other_text]) is None
    assert reanchor_in_blocks(stored, []) is None
    assert reanchor_in_blocks(stored, [other_text, image]) is None
    assert reanchor_in_blocks(stored, [widget]) is None


def test_reanchor_survives_random_edits_outside_the_quote() -> None:
    rng = random.Random(4)
    # The marker appears only in the quote, so the quote is never repeated and
    # there is exactly one right answer after each edit.
    alphabet = "ab c\n#*😀é"
    marker = "¶"

    def text(low: int, high: int) -> str:
        return "".join(rng.choice(alphabet) for _ in range(rng.randint(low, high)))

    for _ in range(200):
        before, quote, after = text(0, 60), text(0, 5) + marker + text(0, 5), text(0, 60)
        start = len(before)
        stored = anchor_at(BLOCK_ID, before + quote + after, start, start + len(quote))

        for _ in range(rng.randint(1, 5)):
            edit_before = rng.random() < 0.5
            side = before if edit_before else after
            i = rng.randint(0, len(side))
            if side and rng.random() < 0.4:
                j = rng.randint(i, len(side))
                side = side[:i] + side[j:]
            else:
                side = side[:i] + text(1, 10) + side[i:]
            if edit_before:
                before = side
            else:
                after = side

        markdown = before + quote + after
        expected = anchor_at(BLOCK_ID, markdown, len(before), len(before) + len(quote))
        assert reanchor(stored, markdown) == expected


def test_reanchor_matches_a_plain_search_on_repetitive_text() -> None:
    # Text from a two-letter alphabet repeats the quote, overlapping, all over
    # the place. Compare with the rules applied by brute force.
    rng = random.Random(16)

    def text(low: int, high: int) -> str:
        return "".join(rng.choice("ab") for _ in range(rng.randint(low, high)))

    def shared(a: str, b: str) -> int:
        count = 0
        while count < min(len(a), len(b)) and a[count] == b[count]:
            count += 1
        return count

    for _ in range(500):
        quote = text(1, 8)
        old_start = rng.randint(0, 20)
        stored = anchor(
            start=old_start,
            end=old_start + len(quote),
            quote=quote,
            prefix=text(0, CONTEXT_LENGTH),
            suffix=text(0, CONTEXT_LENGTH),
        )
        markdown = text(0, 80)
        starts = [
            i for i in range(len(markdown) - len(quote) + 1) if markdown[i:].startswith(quote)
        ]

        result = reanchor(stored, markdown)

        if markdown[old_start : old_start + len(quote)] == quote:
            best: int | None = old_start
        elif not starts:
            best = None
        else:
            best = min(
                starts,
                key=lambda i: (
                    -shared(markdown[max(0, i - CONTEXT_LENGTH) : i][::-1], stored.prefix[::-1])
                    - shared(
                        markdown[i + len(quote) : i + len(quote) + CONTEXT_LENGTH], stored.suffix
                    ),
                    abs(i - old_start),
                    i,
                ),
            )
        if best is None:
            assert result is None
        else:
            assert result == anchor_at(BLOCK_ID, markdown, best, best + len(quote))


def test_reanchor_is_quick_when_a_long_quote_repeats_through_a_full_block() -> None:
    # The worst case for re-finding: the longest quote, overlapping itself at
    # every position of the largest block, and not at its old offsets.
    stored = anchor(start=0, end=MAX_QUOTE, quote="a" * MAX_QUOTE, suffix="b")
    markdown = "c" + "a" * (MAX_MARKDOWN - 1)

    began = time.perf_counter()
    result = reanchor(stored, markdown)
    elapsed = time.perf_counter() - began

    assert result is not None
    assert result.start == 1
    assert elapsed < 1.0
