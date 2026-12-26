"""Splitting a streamed doc into its title and sections (app/services/doc_build_sections.py)."""

import pytest

from app.services.doc_build_sections import (
    Event,
    Section,
    SectionSplitter,
    SectionStart,
    Title,
    split,
)

DOC = (
    "# Rivers of Europe\n"
    "\n"
    "A short tour. The sources don't cover the Volga.\n"
    "\n"
    "## The Rhine\n"
    "\n"
    "It rises in the Alps.\n"
    "\n"
    "### Its delta\n"
    "\n"
    "It meets the Maas.\n"
    "\n"
    "## The Danube\n"
    "\n"
    "It flows east.\n"
)


def feed_all(deltas: list[str]) -> list[Event]:
    splitter = SectionSplitter()
    events: list[Event] = []
    for delta in deltas:
        events += splitter.feed(delta)
    return events + splitter.finish()


def sections(events: list[Event]) -> list[Section]:
    return [event for event in events if isinstance(event, Section)]


def test_takes_the_h1_as_the_title() -> None:
    events = feed_all([DOC])

    assert events[0] == Title("Rivers of Europe")
    assert all("# Rivers of Europe" not in s.markdown for s in sections(events))


def test_intro_before_the_first_section_is_its_own_block() -> None:
    first = sections(feed_all([DOC]))[0]

    assert first == Section(0, "", "A short tour. The sources don't cover the Volga.")


def test_splits_at_level_two_headings() -> None:
    found = sections(feed_all([DOC]))

    assert [(s.index, s.heading) for s in found] == [(0, ""), (1, "The Rhine"), (2, "The Danube")]
    assert found[2].markdown == "## The Danube\n\nIt flows east."


def test_deeper_headings_stay_in_their_section() -> None:
    rhine = sections(feed_all([DOC]))[1]

    assert rhine.markdown == (
        "## The Rhine\n\nIt rises in the Alps.\n\n### Its delta\n\nIt meets the Maas."
    )


@pytest.mark.parametrize("fence", ["```", "~~~", "````"])
def test_a_heading_inside_a_fence_does_not_split(fence: str) -> None:
    text = f"## Code\n\n{fence}md\n## not a heading\n{fence}\n\nAfter.\n## Next\n\nEnd."

    found = sections(feed_all([text]))

    assert [s.heading for s in found] == ["Code", "Next"]
    assert "## not a heading" in found[0].markdown


def test_a_shorter_or_other_fence_does_not_close_one() -> None:
    text = "## A\n\n````\n```\n## inside\n~~~\n## still inside\n````\n## B\n\nb"

    assert [s.heading for s in sections(feed_all([text]))] == ["A", "B"]


def test_the_same_result_however_the_text_is_split() -> None:
    text = DOC.replace("\n", "\r\n") + "```\n## x\n```\n## Last\r\nend"
    whole = feed_all([text])

    assert feed_all(list(text)) == whole
    for cut in range(len(text) + 1):
        assert feed_all([text[:cut], text[cut:]]) == whole, cut
    for a in range(0, len(text), 7):
        for b in range(a, len(text), 11):
            assert feed_all([text[:a], text[a:b], text[b:]]) == whole, (a, b)


def test_crlf_and_cr_are_normalized() -> None:
    text = "# T\r\n\r\nIntro.\r## A\r\rOne.\r\n## B\rTwo."

    found = sections(feed_all([text]))

    assert [s.markdown for s in found] == ["Intro.", "## A\n\nOne.", "## B\nTwo."]
    assert all("\r" not in s.markdown for s in found)


def test_a_cr_lf_split_across_deltas_is_one_line_break() -> None:
    assert sections(feed_all(["## A\r", "\nOne.\r", "\r\n"])) == [Section(0, "A", "## A\nOne.")]


def test_the_last_section_is_flushed_by_finish() -> None:
    splitter = SectionSplitter()

    fed = splitter.feed("## A\n\nOne.\n## B\n\nTwo, still being written")

    assert sections(fed) == [Section(0, "A", "## A\n\nOne.")]
    assert sections(splitter.finish()) == [Section(1, "B", "## B\n\nTwo, still being written")]


def test_section_starts_come_as_each_heading_arrives() -> None:
    splitter = SectionSplitter()

    assert splitter.feed("## A\n") == [SectionStart(0, "A")]
    # "## B" could still become "## Bees": a line counts once it ends.
    assert splitter.feed("One.\n## B") == []
    assert splitter.feed("ees\n") == [Section(0, "A", "## A\nOne."), SectionStart(1, "Bees")]


def test_empty_sections_are_dropped_and_indexes_stay_in_order() -> None:
    text = "# T\n\n\n## \n\n## A\n\nOne.\n##\n## B\nTwo."

    found = sections(feed_all([text]))

    assert [(s.index, s.heading) for s in found] == [(0, "A"), (1, "B")]
    starts = [e for e in feed_all([text]) if isinstance(e, SectionStart)]
    assert [(s.index, s.heading) for s in starts] == [(0, "A"), (1, "B")]


def test_a_heading_only_section_is_kept() -> None:
    assert sections(feed_all(["## Alone\n## Next\nx"]))[0] == Section(0, "Alone", "## Alone")


def test_nul_is_removed() -> None:
    events = feed_all(["# Ti\x00tle\n## A\x00b\nO\x00ne."])

    assert events[0] == Title("Title")
    assert sections(events) == [Section(0, "Ab", "## Ab\nOne.")]


def test_a_doc_with_no_h1_has_no_title_event() -> None:
    events = feed_all(["Intro.\n# Later H1 is text\n## A\nOne."])

    assert not any(isinstance(e, Title) for e in events)
    assert sections(events)[0] == Section(0, "", "Intro.\n# Later H1 is text")


def test_only_the_first_non_blank_line_can_be_the_title() -> None:
    events = feed_all(["\n\n  \n# Title\n# Second\nText"])

    assert events[0] == Title("Title")
    assert sections(events) == [Section(0, "", "# Second\nText")]


@pytest.mark.parametrize("line", ["#Title", "## Title", "#", "# "])
def test_not_a_title_line(line: str) -> None:
    assert not any(isinstance(e, Title) for e in feed_all([line + "\nText"]))


def test_heading_text_is_plain_and_cut_to_200() -> None:
    long = "x" * 300
    found = sections(
        feed_all([f"## **Bold** [link](https://a.example) `code` ##\nA\n## {long}\nB"])
    )

    assert found[0].heading == "Bold link code"
    assert found[1].heading == "x" * 200
    assert found[1].markdown.startswith("## " + long)


@pytest.mark.parametrize(
    ("line", "plain"),
    [
        # Underscores inside a word aren't emphasis (CommonMark), so they stay:
        # the H1 becomes the stored title.
        ("# The max_tokens setting", "The max_tokens setting"),
        ("# snake_case_names in Python", "snake_case_names in Python"),
        ("# Why _this_ matters", "Why this matters"),
        ("# __Strong__ and *em*", "Strong and em"),
    ],
)
def test_intraword_underscores_stay_in_the_title(line: str, plain: str) -> None:
    assert feed_all([line + "\n\n## A\nText"])[0] == Title(plain)


def test_an_indented_heading_line_still_splits() -> None:
    assert [s.heading for s in sections(feed_all(["## A\na\n   ## B\nb"]))] == ["A", "B"]


def test_split_returns_the_title_and_sections_of_a_whole_text() -> None:
    title, found = split(DOC)

    assert title == "Rivers of Europe"
    assert [s.heading for s in found] == ["", "The Rhine", "The Danube"]
    assert split("") == (None, [])
