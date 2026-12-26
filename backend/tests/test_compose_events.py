"""How Compose's stream frames its server-sent events (no database, no network)."""

from app.services.compose_events import sse


def test_sse_splits_every_line_break() -> None:
    # Model text can hold any line break. Each must become its own data line,
    # or the text could end the event early or add a field such as `event:`.
    framed = sse("one\rtwo\nthree\r\nevent: done\n\ndata: forged", "progress")

    assert framed == (
        "event: progress\n"
        "data: one\n"
        "data: two\n"
        "data: three\n"
        "data: event: done\n"
        "data: \n"
        "data: data: forged\n\n"
    )
    # Only the last two characters end the event; no line starts a field but ours.
    body = framed[:-2]
    assert "\n\n" not in body and "\r" not in body
    assert all(line.startswith(("event: ", "data: ")) for line in body.split("\n"))
    assert sum(line.startswith("event: ") for line in body.split("\n")) == 1


def test_sse_names_the_event() -> None:
    assert sse('{"step":"reading"}', "progress") == 'event: progress\ndata: {"step":"reading"}\n\n'
    assert sse("x", None) == "data: x\n\n"
