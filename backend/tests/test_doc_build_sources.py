"""Built docs record the Stacks chunks each section draws on (SPEC §10, block sources).

Claude ends each section with a `[sources: c1, c4]` line naming the chunk refs
it drew on. The server turns those lines into the block's sources and takes
them out of the markdown, in the preview and in the stored doc.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import logging
import uuid
from typing import Any

import pytest

from app.schemas.docs import BlockSource
from app.services import doc_build_prompt
from app.services.compose_prompt import ChunkRef
from app.services.doc_build import take_sources

from .claude_fakes import ClaudeRecorder, blocks_stream, text_stream
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    ada,
    add_source,
    client,
    recorder,
    signing_key,
    tag,
)
from .test_doc_build_stream import stream

SOURCE = uuid.uuid4()
REFS = {
    f"c{n}": ChunkRef(chunk_id=uuid.uuid4(), source_id=SOURCE, content_hash=f"{n:x}" * 64)
    for n in range(1, 5)
}


def source(ref: str) -> BlockSource:
    named = REFS[ref]
    return BlockSource(
        chunk_id=named.chunk_id, source_id=named.source_id, content_hash=named.content_hash
    )


# take_sources, on one section's markdown (no database).


def test_a_marker_becomes_sources_and_leaves_the_markdown() -> None:
    markdown, sources = take_sources("## Rhine\n\nIt rises in the Alps.\n\n[sources: c2, c1]", REFS)

    assert markdown == "## Rhine\n\nIt rises in the Alps."
    assert sources == [source("c2"), source("c1")]


def test_an_empty_marker_is_removed() -> None:
    assert take_sources("## Rhine\n\nText.\n[sources:]", REFS) == ("## Rhine\n\nText.", [])
    assert take_sources("Text.\n  [sources: ]  ", REFS) == ("Text.", [])


def test_markers_inside_a_fence_stay_as_text() -> None:
    text = "## Code\n\n```\n[sources: c1]\n```\n\n~~~~md\n[sources: c2]\n~~~~\n\n[sources: c3]"

    markdown, sources = take_sources(text, REFS)

    assert markdown == "## Code\n\n```\n[sources: c1]\n```\n\n~~~~md\n[sources: c2]\n~~~~"
    assert sources == [source("c3")]


def test_several_markers_in_a_section_are_joined() -> None:
    text = "## A\n\n[sources: c1]\nOne.\n\n[sources: c3, c1]\nTwo.\n[sources:c2]"

    markdown, sources = take_sources(text, REFS)

    assert markdown == "## A\n\nOne.\n\nTwo."
    assert sources == [source("c1"), source("c3"), source("c2")]


def test_unknown_refs_are_dropped(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)

    markdown, sources = take_sources("Text.\n[sources: c9, c2, c77]", REFS)

    assert markdown == "Text."
    assert sources == [source("c2")]
    assert "dropped 2 unknown chunk refs" in caplog.text


def test_no_marker_no_sources() -> None:
    assert take_sources("## A\n\nPlain text.", REFS) == ("## A\n\nPlain text.", [])


@pytest.mark.parametrize(
    "line",
    [
        "Text [sources: c1] inline.",
        "[sources: c1] and more",
        "[sources: one]",
        "[Sources: c1]",
        "[sources: c1,, c2]",
    ],
)
def test_lines_that_only_look_like_markers_stay(line: str) -> None:
    assert take_sources(f"Text.\n{line}", REFS) == (f"Text.\n{line}", [])


def test_the_instructions_ask_for_a_sources_line_per_section() -> None:
    assert "[sources: c1, c4]" in doc_build_prompt.INSTRUCTIONS
    assert "inside a code block" in doc_build_prompt.INSTRUCTIONS


# Through the stream, against Postgres.

RHINE_SOURCE = "# Rhine\n\nThe Rhine rises in the Alps.\n\n# Danube\n\nThe Danube flows east."


def picked(ada: Person) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    workspace = ada.workspace()
    added = add_source(ada, workspace, "Rivers", RHINE_SOURCE)
    chunks = ada.request("GET", f"/stacks/{added['id']}").json()["chunks"]
    return workspace, added, chunks


def named(added: dict[str, Any], chunk: dict[str, Any]) -> dict[str, str]:
    return {
        "chunk_id": chunk["id"],
        "source_id": added["id"],
        "content_hash": chunk["content_hash"],
    }


DOC = (
    "# Rivers\n\nTwo rivers.\n[sources:]\n\n"
    "## The Rhine\n\nIt rises in the Alps.\n\n[sources: c1]\n\n"
    "## The Danube\n\nIt flows east.\n[sources: c2, c9]\n"
)


@pytest.mark.integration
def test_markers_become_block_sources_in_the_stored_doc(
    ada: Person, recorder: ClaudeRecorder
) -> None:
    workspace, added, chunks = picked(ada)
    recorder.queue(text_stream(DOC))

    _, events, _ = stream(ada, workspace, source_ids=[added["id"]])

    name, doc = events[-1]
    assert name == "done"
    assert [b["markdown"] for b in doc["blocks"]] == [
        "Two rivers.",
        "## The Rhine\n\nIt rises in the Alps.",
        "## The Danube\n\nIt flows east.",
    ]
    assert "sources" not in doc["blocks"][0]
    assert doc["blocks"][1]["sources"] == [named(added, chunks[0])]
    assert doc["blocks"][2]["sources"] == [named(added, chunks[1])]
    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc


@pytest.mark.integration
def test_preview_sections_never_contain_a_marker(ada: Person, recorder: ClaudeRecorder) -> None:
    workspace, added, _ = picked(ada)
    # The marker is cut mid-line across deltas, and mid-word.
    cut = DOC.index("[sources: c1]") + 5
    recorder.queue(blocks_stream(("text", [DOC[:cut], DOC[cut : cut + 4], DOC[cut + 4 :]])))

    _, events, _ = stream(ada, workspace, source_ids=[added["id"]])

    previews = [data["markdown"] for name, data in events if name == "section"]
    assert previews == [b["markdown"] for b in events[-1][1]["blocks"]]
    assert all("[sources" not in markdown for markdown in previews)
    assert events[-1][1]["blocks"][1]["sources"]


@pytest.mark.integration
def test_a_section_with_only_a_marker_is_dropped(ada: Person, recorder: ClaudeRecorder) -> None:
    workspace, added, _ = picked(ada)
    recorder.queue(text_stream("# Rivers\n\n[sources: c1]\n\n## One\n\nText.\n[sources: c2]"))

    _, events, _ = stream(ada, workspace, source_ids=[added["id"]])

    assert [b["markdown"] for b in events[-1][1]["blocks"]] == ["## One\n\nText."]
    # The preview numbers sections as the stored doc's blocks: the dropped one takes no index.
    assert [(name, data) for name, data in events if name.startswith("section")] == [
        ("section_start", {"index": 0, "heading": "One"}),
        ("section", {"index": 0, "heading": "One", "markdown": "## One\n\nText."}),
    ]


def test_a_bare_heading_left_with_only_a_marker_is_dropped() -> None:
    # A "##" with no heading text and no body is no section (doc_build_sections);
    # stripping its marker mustn't turn it into a block of "##".
    assert take_sources("## \n[sources: c1]", REFS) == ("", [source("c1")])
    assert take_sources("## **\n\n[sources:]", REFS) == ("", [])
    assert take_sources("## Heading\n[sources:]", REFS) == ("## Heading", [])
