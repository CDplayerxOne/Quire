"""How an Ask answer is written into a doc when it's promoted (pure, no database)."""

from app.services.compose import promoted_markdown


def test_markdown_quotes_the_question_in_bold_then_the_answer() -> None:
    assert promoted_markdown("Why?", "Because.\n\nThat's all.") == (
        "> **Why?**\n>\n> Because.\n>\n> That's all."
    )


def test_markdown_reads_crlf_and_cr_as_line_breaks() -> None:
    assert promoted_markdown("Why?", "One.\r\nTwo.\rThree.") == (
        "> **Why?**\n>\n> One.\n> Two.\n> Three."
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
