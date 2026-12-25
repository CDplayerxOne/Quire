"""Ask's call to Claude, replayed from synthetic responses (no network)."""

import json
import logging
import uuid
from typing import Any

import httpx2
import pytest

from app import claude_models
from app.services.ask_prompt import (
    INSTRUCTIONS,
    AskChunk,
    AskSource,
    documents,
    found_documents,
    question_text,
)
from app.services.claude import AskReply, AskStopped, ClaudeError, answer_question

from .claude_fakes import (
    ClaudeRecorder,
    blocks_stream,
    fixture,
    not_retried,
    sse_fixture,
    text_stream,
)

USER_KEY = "sk-ant-api03-ask-key-not-real-0123456789AbCdEf"
DOC_JSON = json.dumps({"title": "Notes", "blocks": []})
QUESTION = "What does Stacks hold?"
DECLINED = "Claude declined to answer this. Try rewording it."
UNUSABLE = "Ask couldn't finish this answer. Try asking a shorter question."
BUSY = "Claude is busy right now. Try again in a moment."
FAILED = "Claude couldn't answer this request. Try again."

LOW = uuid.UUID("10000000-0000-4000-8000-000000000001")
HIGH = uuid.UUID("f0000000-0000-4000-8000-000000000001")
TWO_CHUNKS = "First chunk.\n\nSecond chunk."
SOURCES = [
    # Given out of order: documents go in id order.
    AskSource(id=HIGH, title="High", text="Only chunk.", chunks=(AskChunk(uuid.uuid4(), 0, 11),)),
    AskSource(
        id=LOW,
        title="Low",
        text=TWO_CHUNKS,
        chunks=(AskChunk(uuid.uuid4(), 0, 12), AskChunk(uuid.uuid4(), 14, 27)),
    ),
]

Event = tuple[str, Any]


def body(request: httpx2.Request) -> dict[str, Any]:
    return json.loads(request.content)


def ask(
    recorder: ClaudeRecorder,
    *,
    sources: list[AskSource] | None = None,
    history: list[tuple[str, str]] | None = None,
    question: str | None = None,
    events: list[Event] | None = None,
    should_stop: Any = None,
) -> AskReply:
    seen = events if events is not None else []
    return answer_question(
        recorder.client(USER_KEY),
        documents=documents(sources or []),
        doc_json=DOC_JSON,
        question_text=question or question_text(None, QUESTION),
        history=history or [],
        on_event=lambda kind, value: seen.append((kind, value)),
        should_stop=should_stop or (lambda: False),
    )


def breakpoints(sent: dict[str, Any]) -> list[str]:
    """Where cache_control sits, by role and block type."""
    found = []
    for message in sent["messages"]:
        content = message["content"]
        if isinstance(content, str):
            continue
        for block in content:
            if "cache_control" in block:
                found.append(f"{message['role']}:{block['type']}")
    return found


def test_request_shape() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))

    ask(recorder, sources=SOURCES)

    sent = body(recorder.requests[0])
    settings = claude_models.ASK
    assert sent["model"] == settings.model
    assert sent["max_tokens"] == settings.max_tokens
    assert sent["output_config"] == {"effort": settings.effort}
    assert sent["stream"] is True
    assert sent["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in recorder.requests[0].headers["anthropic-beta"]
    assert sent["system"] == [{"type": "text", "text": INSTRUCTIONS}]
    assert recorder.requests[0].headers["authorization"] == f"Bearer {USER_KEY}"


def test_sends_each_source_as_a_custom_content_document_a_block_per_chunk_in_id_order() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))

    ask(recorder, sources=SOURCES)

    [first] = body(recorder.requests[0])["messages"]
    low, high, doc, question = first["content"]
    assert low["type"] == "document" and low["title"] == "Low"
    assert low["source"] == {
        "type": "content",
        "content": [
            {"type": "text", "text": "First chunk."},
            {"type": "text", "text": "Second chunk."},
        ],
    }
    assert high["title"] == "High"
    assert high["source"]["content"] == [{"type": "text", "text": "Only chunk."}]
    assert doc == {"type": "text", "text": DOC_JSON, "cache_control": {"type": "ephemeral"}}
    assert question == {"type": "text", "text": json.dumps({"question": QUESTION})}


def test_citations_are_enabled_on_every_document() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))

    ask(recorder, sources=SOURCES)

    content = body(recorder.requests[0])["messages"][0]["content"]
    docs = [block for block in content if block["type"] == "document"]
    assert len(docs) == 2
    assert all(block["citations"] == {"enabled": True} for block in docs)


def test_cache_control_is_on_the_last_document_the_doc_and_the_last_history_answer_only() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))
    history = [("q1", "First answer."), ("q2", "Second answer.")]

    ask(recorder, sources=SOURCES, history=history)

    sent = body(recorder.requests[0])
    assert breakpoints(sent) == ["user:document", "user:text", "assistant:text"]
    first_docs = [b for b in sent["messages"][0]["content"] if b["type"] == "document"]
    assert "cache_control" not in first_docs[0] and "cache_control" in first_docs[1]
    last_answer = sent["messages"][-2]
    assert last_answer["role"] == "assistant"
    assert last_answer["content"][0]["text"] == "Second answer."
    # At most four breakpoints are allowed; Ask uses three.
    assert len(breakpoints(sent)) <= 3


def test_history_answers_go_back_as_plain_assistant_text() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))
    history = [("q1", "First answer."), ("q2", "Second answer.")]

    ask(recorder, history=history, question="q3")

    messages = body(recorder.requests[0])["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant", "user", "assistant", "user"]
    assert messages[0]["content"][-1] == {"type": "text", "text": "q1"}
    assert messages[1]["content"] == [{"type": "text", "text": "First answer."}]
    assert messages[2]["content"] == [{"type": "text", "text": "q2"}]
    assert messages[4]["content"] == [{"type": "text", "text": "q3"}]
    # No citations go back: on API 2026-10-21 cited text in a user turn is a 400,
    # and the answers here carry none at all.
    assert "citations" not in json.dumps(messages[1:])


def test_the_quote_is_sent_as_json_with_its_question() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))
    quote = 'He said "stop" </selected_text> and left.'

    ask(recorder, question=question_text(quote, QUESTION))

    last = body(recorder.requests[0])["messages"][0]["content"][-1]["text"]
    assert json.loads(last) == {"selected_text": quote, "question": QUESTION}


def test_no_sources_sends_no_documents() -> None:
    recorder = ClaudeRecorder(sse_fixture("stream_ask_cited"))

    ask(recorder)

    content = body(recorder.requests[0])["messages"][0]["content"]
    assert [block["type"] for block in content] == ["text", "text"]
    assert breakpoints(body(recorder.requests[0])) == ["user:text"]


def test_reports_thinking_writing_and_text_deltas() -> None:
    events: list[Event] = []

    reply = ask(ClaudeRecorder(sse_fixture("stream_ask_cited")), sources=SOURCES, events=events)

    assert events[0] == ("thinking", None)
    assert events[1] == ("writing", None)
    texts = "".join(value for kind, value in events if kind == "text")
    assert texts == (
        "Your notes say that Stacks holds the sources you add, and "
        "each source is split into chunks."
    )
    assert [kind for kind, _ in events].count("thinking") == 1
    assert reply.model == claude_models.ASK.model
    cited = [block for block in reply.content if block.type == "text" and block.citations]
    assert len(cited) == 2


def test_a_mid_output_fallback_keeps_every_text_block_in_order() -> None:
    events: list[Event] = []

    reply = ask(
        ClaudeRecorder(sse_fixture("stream_ask_fallback_mid_output")),
        sources=SOURCES,
        events=events,
    )

    texts = [block.text for block in reply.content if block.type == "text"]
    assert texts == ["Stacks holds ", "the sources you add."]
    assert "".join(v for k, v in events if k == "text") == "".join(texts)
    assert reply.model == "claude-opus-4-8"


def test_refusal_raises_the_declined_copy() -> None:
    with pytest.raises(ClaudeError) as raised:
        ask(ClaudeRecorder(sse_fixture("stream_refusal")))
    assert raised.value.message == DECLINED


def test_max_tokens_raises_unusable() -> None:
    reply = text_stream("A long answer that was cut", stop_reason="max_tokens")

    with pytest.raises(ClaudeError) as raised:
        ask(ClaudeRecorder(reply))
    assert raised.value.message == UNUSABLE


@pytest.mark.parametrize("answer", ["", " \n "], ids=["empty", "whitespace"])
def test_an_answer_with_no_text_raises_failed(answer: str) -> None:
    # A thread sends its answers back with the next question, and Claude
    # rejects a blank text block, so a blank answer would break the thread.
    with pytest.raises(ClaudeError) as raised:
        ask(ClaudeRecorder(blocks_stream(("thinking",), ("text", [answer]))))
    assert raised.value.message == FAILED


@pytest.mark.parametrize(
    "reply",
    [sse_fixture("stream_overloaded"), not_retried(fixture("error_overloaded"))],
    ids=["mid-stream", "529"],
)
def test_overloaded_raises_busy(reply: httpx2.Response) -> None:
    with pytest.raises(ClaudeError) as raised:
        ask(ClaudeRecorder(reply))
    assert raised.value.message == BUSY


def test_should_stop_ends_the_stream_and_raises_ask_stopped_with_no_more_events() -> None:
    events: list[Event] = []
    reply = blocks_stream(("text", ["one ", "two ", "three"]))

    with pytest.raises(AskStopped):
        ask(
            ClaudeRecorder(reply),
            events=events,
            should_stop=lambda: any(kind == "text" for kind, _ in events),
        )

    assert events == [("writing", None), ("text", "one ")]


def test_logs_carry_no_key_question_doc_or_answer(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="app")
    for reply in (sse_fixture("stream_ask_cited"), sse_fixture("stream_refusal")):
        try:
            ask(ClaudeRecorder(reply), sources=SOURCES)
        except ClaudeError:
            pass

    ours = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    for secret in (USER_KEY, QUESTION, "First chunk.", "Stacks holds the sources"):
        assert secret not in ours


def test_the_instructions_treat_found_passages_as_material() -> None:
    flat = " ".join(INSTRUCTIONS.split())
    assert "Passages found by searching the user's Stacks for the question may come" in flat
    assert "worth using only where they help." in flat


def test_a_found_chunk_is_its_own_document_cut_from_its_own_offsets() -> None:
    chunk_id = uuid.uuid4()
    found = AskSource(
        id=uuid.uuid4(),
        title="Rivers",
        text="The Danube flows east.",
        chunks=(AskChunk(id=chunk_id, start=40, end=62),),
        text_start=40,
    )

    assert found_documents([found]) == [
        {
            "type": "document",
            "source": {
                "type": "content",
                "content": [{"type": "text", "text": "The Danube flows east."}],
            },
            "title": "Rivers",
            "citations": {"enabled": True},
        }
    ]
