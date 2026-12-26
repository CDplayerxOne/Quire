"""How accepting an edit updates its block's sources (compose._applied), without a database."""

import uuid
from typing import Any

from app.schemas.compose import EditText
from app.schemas.docs import MAX_BLOCK_SOURCES, BlockSource
from app.services.anchors import anchor_at
from app.services.compose import _applied

BLOCK = "0b6e1f2a-0000-4000-8000-000000000001"
MARKDOWN = "Ask about them in the margin."
A = str(uuid.UUID(int=1))
B = str(uuid.UUID(int=2))


def entry(source_id: str, n: int) -> dict[str, str]:
    return {
        "chunk_id": str(uuid.UUID(int=1000 + n)),
        "source_id": source_id,
        "content_hash": f"{n:064x}",
    }


def edit(*added: dict[str, str]) -> EditText:
    start = MARKDOWN.index("in the margin")
    return EditText(
        anchor=anchor_at(uuid.UUID(BLOCK), MARKDOWN, start, start + len("in the margin")),
        markdown="beside the text",
        sources=[BlockSource.model_validate(item) for item in added],
    )


def block(sources: list[dict[str, str]] | None) -> list[dict[str, Any]]:
    item: dict[str, Any] = {"id": BLOCK, "type": "text", "markdown": MARKDOWN}
    if sources is not None:
        item["sources"] = sources
    return [item]


def hashes(*entries: dict[str, str]) -> frozenset[str]:
    return frozenset(item["content_hash"] for item in entries)


def test_outdated_entries_of_cited_sources_are_dropped_before_the_merge() -> None:
    current_a, outdated_a, outdated_b = entry(A, 1), entry(A, 2), entry(B, 3)
    added = entry(A, 4)

    [result], _ = _applied(
        edit(added),
        block([outdated_a, current_a, outdated_b]),
        {A: hashes(current_a, added)},
    )

    assert result["sources"] == [current_a, outdated_b, added]


def test_the_cap_of_32_applies_after_dropping() -> None:
    outdated = [entry(A, n) for n in range(4)]
    current = [entry(A, n) for n in range(4, MAX_BLOCK_SOURCES + 2)]
    added = [entry(A, n) for n in range(100, 104)]

    [result], _ = _applied(
        edit(*added), block([*outdated, *current]), {A: hashes(*current, *added)}
    )

    assert len(result["sources"]) == MAX_BLOCK_SOURCES
    assert result["sources"] == [*current, *added][:MAX_BLOCK_SOURCES]


def test_without_current_hashes_it_merges_as_before() -> None:
    existing = [entry(A, 1), entry(B, 2)]
    added = entry(A, 3)

    [result], _ = _applied(edit(added), block(existing))

    assert result["sources"] == [*existing, added]


def test_a_block_left_with_no_sources_has_no_sources_key() -> None:
    [result], _ = _applied(edit(), block([entry(A, 1)]), {A: frozenset()})

    assert "sources" not in result
