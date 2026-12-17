"""Splitting a Stacks source into chunks with stable boundaries and hashes.

Built content records the hashes of the chunks it came from (SPEC §10,
staleness), so these rules are pinned: changing them flags built content as
possibly stale. tests/fixtures/stacks/chunking.json holds the golden cases.
"""

import hashlib
import json
import unicodedata
from pathlib import Path

import pytest

from app.services.stacks_chunks import (
    MAX_CHUNK_CHARS,
    ChunkSpan,
    normalize_source_text,
    split_into_chunks,
)

GOLDEN = json.loads(
    (Path(__file__).parent / "fixtures" / "stacks" / "chunking.json").read_text(encoding="utf-8")
)

SAMPLE = """# Intro

Stacks holds the sources a doc is built from.

Each source is split into chunks.

## Details

A chunk never crosses a heading.

```python
def f():

    return 1
```

Last words."""


def chunks(text: str) -> list[ChunkSpan]:
    return split_into_chunks(normalize_source_text(text))


def hashes(text: str) -> list[str]:
    return [chunk.content_hash for chunk in chunks(text)]


def words(count: int, word: str = "word") -> str:
    return " ".join([word] * count)


def test_same_text_gives_same_chunks_and_hashes() -> None:
    assert chunks(SAMPLE) == chunks(SAMPLE)
    assert len(chunks(SAMPLE)) >= 2


def test_crlf_and_lf_give_the_same_hashes() -> None:
    assert hashes(SAMPLE.replace("\n", "\r\n")) == hashes(SAMPLE)
    assert hashes(SAMPLE.replace("\n", "\r")) == hashes(SAMPLE)


def test_nfc_and_nfd_give_the_same_hashes() -> None:
    text = "# Café\n\nNaïve résumé."
    nfd = unicodedata.normalize("NFD", text)
    assert nfd != text

    assert hashes(nfd) == hashes(text)
    assert normalize_source_text(nfd) == unicodedata.normalize("NFC", text)


def test_normalizing_strips_only_trailing_whitespace_at_the_end() -> None:
    assert normalize_source_text("  a  \n\n b \n\n\t ") == "  a  \n\n b"


def test_hash_is_sha256_of_the_chunk_text() -> None:
    for chunk in chunks(SAMPLE):
        assert chunk.content_hash == hashlib.sha256(chunk.text.encode("utf-8")).hexdigest()


def test_chunk_text_is_the_slice_at_its_offsets() -> None:
    # Emoji (outside the BMP) and a combining accent NFC can't compose come
    # first, so offsets in UTF-16 units or bytes would be off.
    text = normalize_source_text("😀 q\u0307 first\n\n# Heading\n\nsecond 🧪 part\n\n" + SAMPLE)

    spans = split_into_chunks(text)

    assert spans
    for chunk in spans:
        assert chunk.text == text[chunk.start : chunk.end]
    assert spans[0].start == 0
    assert spans[0].text.startswith("😀")


def test_no_chunk_is_longer_than_the_limit() -> None:
    text = "\n\n".join(words(n) for n in (10, 300, 50, 900, 5, 400)) + "\n\n" + "x" * 5_000

    spans = chunks(text)

    assert spans
    assert all(len(chunk.text) <= MAX_CHUNK_CHARS for chunk in spans)


def test_short_paragraphs_are_packed_together() -> None:
    spans = chunks("One.\n\nTwo.\n\nThree.")

    assert [chunk.text for chunk in spans] == ["One.\n\nTwo.\n\nThree."]


def test_paragraphs_that_dont_fit_start_a_new_chunk() -> None:
    first = words(300)  # 1,499 characters
    second = words(150)

    spans = chunks(f"{first}\n\n{second}")

    assert [chunk.text for chunk in spans] == [first, second]


def test_headings_start_a_new_chunk() -> None:
    spans = chunks("Intro.\n\n# One\n\nBody one.\n\n## Two\nBody two.")

    assert [chunk.text for chunk in spans] == [
        "Intro.",
        "# One\n\nBody one.",
        "## Two\nBody two.",
    ]


def test_hash_signs_without_a_space_are_not_headings() -> None:
    spans = chunks("Intro.\n\n#hashtag\n\n####### seven\n\n#!shebang")

    assert len(spans) == 1


def test_editing_one_section_keeps_other_sections_hashes() -> None:
    sections = [
        f"# Section {n}\n\n{words(400, f'w{n}')}\n\n{words(400, f'v{n}')}" for n in range(3)
    ]
    before = hashes("\n\n".join(sections))
    edited = list(sections)
    edited[1] = edited[1].replace("w1 w1", "w1 changed w1", 1)

    after = hashes("\n\n".join(edited))

    assert len(after) == len(before)
    changed = [i for i, (a, b) in enumerate(zip(before, after, strict=True)) if a != b]
    assert changed
    section_1 = [i for i, chunk in enumerate(chunks("\n\n".join(edited))) if "w1" in chunk.text]
    assert set(changed) <= set(section_1)


def test_blank_lines_between_chunks_dont_change_hashes() -> None:
    tight = "Intro.\n# One\nBody.\n## Two\nMore."
    loose = "\n\n\nIntro.\n\n\n\n# One\nBody.\n\n\n## Two\nMore.\n\n\n"

    assert hashes(loose) == hashes(tight)


def test_long_paragraph_is_cut_at_whitespace() -> None:
    paragraph = words(1_000)  # 4,999 characters, a space every 5

    spans = chunks(paragraph)

    assert len(spans) == 3
    for chunk in spans:
        assert chunk.text == chunk.text.strip()
        assert not chunk.text.endswith("wor")
        assert set(chunk.text.split(" ")) == {"word"}
    assert " ".join(chunk.text for chunk in spans) == paragraph


def test_paragraph_without_spaces_is_cut_at_the_limit() -> None:
    paragraph = "x" * (MAX_CHUNK_CHARS * 2 + 10)

    spans = chunks(paragraph)

    assert [len(chunk.text) for chunk in spans] == [MAX_CHUNK_CHARS, MAX_CHUNK_CHARS, 10]
    assert [chunk.start for chunk in spans] == [0, MAX_CHUNK_CHARS, MAX_CHUNK_CHARS * 2]


def test_fenced_code_with_blank_lines_stays_together() -> None:
    code = "```python\ndef f():\n\n\n    return 1\n```"
    tilde = "~~~\na\n\nb\n~~~"

    spans = chunks(f"{words(380)}\n\n{code}\n\n{words(380)}\n\n{tilde}")

    assert any(code in chunk.text for chunk in spans)
    assert any(tilde in chunk.text for chunk in spans)


def test_heading_inside_a_fence_is_not_a_section() -> None:
    spans = chunks("Intro.\n\n```bash\n# a comment, not a heading\necho hi\n```\n\nAfter.")

    assert len(spans) == 1


def test_an_unclosed_fence_runs_to_the_end() -> None:
    spans = chunks("Intro.\n\n```\ncode\n\n# not a heading\n\nmore")

    assert len(spans) == 1


def test_positions_count_up_from_zero() -> None:
    spans = chunks(SAMPLE + "\n\n" + words(1_000))

    assert [chunk.position for chunk in spans] == list(range(len(spans)))
    starts = [chunk.start for chunk in spans]
    assert starts == sorted(starts)


def test_empty_text_has_no_chunks() -> None:
    assert chunks("") == []
    assert chunks(" \n\n\t") == []


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[case["name"] for case in GOLDEN["cases"]])
def test_golden_hashes(case: dict[str, object]) -> None:
    text = normalize_source_text(str(case["text"]))

    spans = [
        {
            "position": chunk.position,
            "start": chunk.start,
            "end": chunk.end,
            "content_hash": chunk.content_hash,
        }
        for chunk in split_into_chunks(text)
    ]

    assert spans == case["chunks"]
