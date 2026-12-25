"""How an Ask answer is written into a doc when it's promoted (pure, no database)."""

from app.services.compose import promoted_markdown


def test_markdown_quotes_the_question_in_bold_then_the_answer() -> None:
    assert promoted_markdown("Why?", "Because.\n\nThat's all.") == (
        "> **Why?**\n>\n> Because.\n>\n> That's all."
    )


def test_markdown_reads_crlf_and_cr_as_line_breaks() -> None:
    assert promoted_markdown("Why?", "One.\r\nTwo.\rThree.") == (
        "> **Why?**\n>\n> One.  \n> Two.  \n> Three."
    )


def test_markdown_puts_a_multi_line_question_on_one_line() -> None:
    assert promoted_markdown("Why\nnow?\r\nReally?", "Yes.") == (
        "> **Why now? Really?**\n>\n> Yes."
    )


def test_markdown_escapes_punctuation_so_text_stays_literal() -> None:
    markdown = promoted_markdown("# Is **this** `code`?", '<img src=x onerror="a()"> [x](y) | ! _')

    assert markdown == (
        "> **\\# Is \\*\\*this\\*\\* \\`code\\`?**\n>\n"
        '> \\<img src=x onerror="a()"\\> \\[x\\](y) \\| \\! \\_'
    )


def test_markdown_escapes_backslashes_first() -> None:
    assert promoted_markdown("a\\b", "\\*") == "> **a\\\\b**\n>\n> \\\\\\*"


def test_markdown_keeps_each_answer_line_on_its_own_line() -> None:
    # Ask shows the answer's line breaks, so each line ends in a hard break
    # (two spaces) unless the next line is blank or there is none.
    assert promoted_markdown("Why?", "One.\nTwo.\n\nThree.") == (
        "> **Why?**\n>\n> One.  \n> Two.\n>\n> Three."
    )


def test_markdown_breaks_after_a_bare_url_without_joining_it() -> None:
    # A trailing backslash would become part of the URL GFM links.
    assert promoted_markdown("Why?", "See https://example.com\nNext") == (
        "> **Why?**\n>\n> See https://example.com  \n> Next"
    )


def test_markdown_escapes_line_starts_that_would_make_headings_lists_or_rules() -> None:
    answer = "Title\n===\nNext\n---\n- item\n+ item\n1. one\n22) two\n1.5 is fine"

    assert promoted_markdown("Why?", answer) == (
        "> **Why?**\n>\n"
        "> Title  \n> \\===  \n> Next  \n> \\---  \n> \\- item  \n> \\+ item  \n"
        "> 1\\. one  \n> 22\\) two  \n> 1.5 is fine"
    )


def test_markdown_escapes_tildes_so_nothing_is_struck_through_or_fenced() -> None:
    assert promoted_markdown("~Why~?", "~~gone~~\n~~~") == (
        "> **\\~Why\\~?**\n>\n> \\~\\~gone\\~\\~  \n> \\~\\~\\~"
    )


def test_markdown_drops_spaces_around_lines_so_nothing_becomes_code() -> None:
    assert promoted_markdown("Why?", "    code  \n\t- tab\n  \nend") == (
        "> **Why?**\n>\n> code  \n> \\- tab\n>\n> end"
    )
