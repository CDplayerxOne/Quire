"""Split a doc's markdown into its title and sections as it streams (pure, no I/O).

The doc build asks Claude for one markdown doc: a `# Title` line, an optional
intro, then sections that each start with a `## Heading` line. Each section
becomes one text block. The splitter reads whole lines only, so the events it
gives are the same however the text is cut into deltas:

- the first non-blank line, if it is `# ` and text, is the title (not a block);
- text before the first `## ` heading is section 0, the intro (heading "");
- a `## ` line outside a ``` or ~~~ fence starts a new section, while `###`
  and deeper stay inside theirs;
- a section's markdown is its lines, heading included, trimmed; a section with
  no heading text and no body is dropped;
- CRLF and CR become LF, and U+0000 (which Postgres can't store) is removed.

Model output is data: headings are only reported as plain text for progress.
"""

import re
from dataclasses import dataclass

# A heading as shown in progress is cut to this many characters.
MAX_HEADING = 200

# Up to three spaces of indent, as in CommonMark; four would be code.
_H1 = re.compile(r"^ {0,3}# +(\S.*)$")
_H2 = re.compile(r"^ {0,3}##(?:[ \t]+(.*))?$")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
# A closing sequence of #s, as in "## Heading ##".
_CLOSING = re.compile(r"(?:^|[ \t]+)#+[ \t]*$")
_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
# Emphasis and code marks. An underscore inside a word isn't emphasis
# (CommonMark), so "max_tokens" keeps its: the H1 becomes the stored title.
_MARKS = re.compile(r"[*`]+|(?<!\w)_+|_+(?!\w)")


@dataclass(frozen=True)
class Title:
    text: str


@dataclass(frozen=True)
class SectionStart:
    index: int
    heading: str


@dataclass(frozen=True)
class Section:
    index: int
    heading: str
    markdown: str


Event = Title | SectionStart | Section


def plain_heading(text: str) -> str:
    """A heading's text without markdown marks or a closing #-sequence, cut to MAX_HEADING."""
    text = _CLOSING.sub("", text.strip())
    text = _MARKS.sub("", _LINK.sub(r"\1", text))
    return " ".join(text.split())[:MAX_HEADING]


class SectionSplitter:
    """Feed it text deltas in order, then call finish() once."""

    def __init__(self) -> None:
        self._pending = ""
        self._seen_text = False
        self._fence: str | None = None
        self._lines: list[str] = []
        self._heading = ""
        self._in_heading_section = False
        # The current section's index, given as soon as it has heading text.
        self._index: int | None = None
        self._next_index = 0

    def feed(self, delta: str) -> list[Event]:
        self._pending += delta.replace("\x00", "")
        # A CR at the end may be the first half of a CRLF still to come.
        held = ""
        if self._pending.endswith("\r"):
            self._pending, held = self._pending[:-1], "\r"
        text = _normalize(self._pending)
        *complete, rest = text.split("\n")
        self._pending = rest + held
        events: list[Event] = []
        for line in complete:
            events += self._line(line)
        return events

    def finish(self) -> list[Event]:
        events: list[Event] = []
        text = _normalize(self._pending)
        self._pending = ""
        for line in text.split("\n"):
            events += self._line(line)
        return events + self._flush()

    def _line(self, line: str) -> list[Event]:
        if not self._seen_text:
            if not line.strip():
                return []
            self._seen_text = True
            title = _H1.match(line)
            if title:
                text = plain_heading(title.group(1))
                if text:
                    return [Title(text)]
        if self._fence is not None:
            if _closes(line, self._fence):
                self._fence = None
            self._lines.append(line)
            return []
        fence = _FENCE.match(line)
        if fence:
            self._fence = fence.group(1)
            self._lines.append(line)
            return []
        heading = _H2.match(line)
        if heading is None:
            self._lines.append(line)
            return []
        events = self._flush()
        self._lines = [line]
        self._in_heading_section = True
        self._heading = plain_heading(heading.group(1) or "")
        self._index = None
        if self._heading:
            self._index = self._take_index()
            events.append(SectionStart(self._index, self._heading))
        return events

    def _flush(self) -> list[Event]:
        lines, self._lines = self._lines, []
        markdown = "\n".join(lines).strip()
        if self._index is None:
            # No heading text: kept only if there's more than a bare "##" line.
            body = lines[1:] if self._in_heading_section else lines
            if not "\n".join(body).strip():
                return []
            self._index = self._take_index()
        return [Section(self._index, self._heading, markdown)]

    def _take_index(self) -> int:
        index = self._next_index
        self._next_index += 1
        return index


def _normalize(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _closes(line: str, fence: str) -> bool:
    stripped = line.strip()
    marker = fence[0]
    return (
        len(line) - len(line.lstrip(" ")) <= 3
        and len(stripped) >= len(fence)
        and set(stripped) == {marker}
    )


def split(text: str) -> tuple[str | None, list[Section]]:
    """The title (if any) and the sections of a whole doc."""
    splitter = SectionSplitter()
    events = splitter.feed(text) + splitter.finish()
    title = next((event.text for event in events if isinstance(event, Title)), None)
    return title, [event for event in events if isinstance(event, Section)]
