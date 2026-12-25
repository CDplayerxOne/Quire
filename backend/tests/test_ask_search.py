"""Ask searching Stacks as well as reading the picked sources (needs a migrated Postgres).

Claude is replaced by recorded or built responses (tests/claude_fakes.py) and
Voyage by tests/voyage_fakes.py. Vectors are written straight into the
chunks, so each test chooses what search finds. Nothing here touches the network.
"""

# The tests take other modules' fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import json
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlmodel import Session

from app.services.stacks_embeddings import MODEL

from .claude_fakes import ClaudeRecorder, blocks_stream, sse_fixture
from .people import Person
from .test_ask_stream import QUESTION, SELECTED, expected_citation, stream, two_sources
from .test_compose import (  # noqa: F401 (fixtures)
    B1,
    ada,
    add_source,
    new_doc,
    person,
    recorder,
    signing_key,
    tag,
)
from .test_compose_search import (  # noqa: F401 (fixtures)
    client,
    indexed,
    near,
    voyage,
    with_key,
)
from .voyage_fakes import FakeVoyage

pytestmark = pytest.mark.integration

EPHEMERAL = {"type": "ephemeral"}
FOUND_TEXT = "# Rhine\n\nThe Rhine meets the sea.\n\n# Danube\n\nThe Danube flows east."


def index_one_chunk(db_engine: Engine, chunk_id: str, rank: int) -> None:
    with Session(db_engine) as session:
        session.execute(
            text(
                "UPDATE stacks_chunk SET embedding = CAST(:vector AS vector),"
                " embedding_model = :model WHERE public_id = :chunk"
            ),
            {"vector": str(near(rank)), "model": MODEL, "chunk": chunk_id},
        )
        session.commit()


def found_source(who: Person, workspace: str, db_engine: Engine) -> dict[str, Any]:
    """A source of two chunks. Only its second chunk is searchable in the workspace."""
    made = add_source(who, workspace, "Rivers", FOUND_TEXT)
    read = dict(who.request("GET", f"/stacks/{made['id']}").json())
    assert len(read["chunks"]) == 2
    with Session(db_engine) as session:
        # Adding a source indexed it with the fake's vectors; keep only the chosen one.
        session.execute(
            text(
                "UPDATE stacks_chunk SET embedding = NULL, embedding_model = NULL"
                " WHERE source_id IN (SELECT s.id FROM stacks_source s"
                " JOIN workspace w ON w.id = s.workspace_id WHERE w.public_id = :workspace)"
            ),
            {"workspace": workspace},
        )
        session.commit()
    index_one_chunk(db_engine, read["chunks"][1]["id"], 1)
    return read


def found_document(text_: str, title: str = "Rivers") -> dict[str, Any]:
    return {
        "type": "document",
        "source": {"type": "content", "content": [{"type": "text", "text": text_}]},
        "title": title,
        "citations": {"enabled": True},
    }


def sent(recorder: ClaudeRecorder) -> dict[str, Any]:
    return dict(json.loads(recorder.requests[-1].content))


def queries(voyage: FakeVoyage) -> list[list[str]]:
    return [r["input"] for r in voyage.requests if r["input_type"] == "query"]


def test_found_chunks_are_cited_documents_in_the_current_turn_after_the_picked_ones(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = two_sources(ada, workspace)
    found_source(ada, workspace, db_engine)
    recorder.queue(sse_fixture("stream_ask_cited"))

    _, events, _ = stream(ada, doc["id"], source_ids=[s["id"] for s in picked])

    assert events[-1][0] == "done"
    [message] = sent(recorder)["messages"]
    content = message["content"]
    assert [part["type"] for part in content] == [
        "document",
        "document",
        "text",
        "document",
        "text",
    ]
    assert [part.get("title") for part in content[:2]] == [s["title"] for s in picked]
    assert content[1]["cache_control"] == EPHEMERAL
    assert content[2]["cache_control"] == EPHEMERAL
    assert content[3] == found_document("# Danube\n\nThe Danube flows east.")
    assert json.loads(content[4]["text"]) == {"question": QUESTION}


def test_a_citation_of_a_found_chunk_maps_to_that_chunk_with_its_excerpt_from_our_text(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    [picked, _] = two_sources(ada, workspace)
    found = found_source(ada, workspace, db_engine)
    # Document 0 is the one picked source; document 1 is the found chunk.
    recorder.queue(blocks_stream(("cited", "The Danube flows east.", 1, 0, 1)))

    _, events, _ = stream(ada, doc["id"], source_ids=[picked["id"]])

    name, done = events[-1]
    assert name == "done"
    chunk = found["chunks"][1]
    assert chunk["start"] > 0
    assert done["citations"] == [
        {
            "source_id": found["id"],
            "source_title": "Rivers",
            "chunk_ids": [chunk["id"]],
            "start": chunk["start"],
            "end": chunk["end"],
            "excerpt": FOUND_TEXT[chunk["start"] : chunk["end"]],
        }
    ]
    assert done["segments"] == [{"text": "The Danube flows east.", "citations": [0]}]


def test_a_citation_past_the_found_documents_is_dropped(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    found_source(ada, workspace, db_engine)
    recorder.queue(blocks_stream(("cited", "Made up.", 1, 0, 1)))

    _, events, _ = stream(ada, doc["id"])

    assert events[-1][1]["citations"] == []


def test_with_history_found_documents_go_in_the_last_user_message_only(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    found_source(ada, workspace, db_engine)
    recorder.queue(sse_fixture("stream_ask_cited"))
    history = [{"question": "First?", "answer": "First answer."}]

    _, events, _ = stream(ada, doc["id"], history=history)

    assert events[-1][0] == "done"
    messages = sent(recorder)["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert [part["type"] for part in messages[0]["content"]] == ["text", "text"]
    assert messages[1]["content"][0]["cache_control"] == EPHEMERAL
    found_part, question = messages[2]["content"]
    assert found_part == found_document("# Danube\n\nThe Danube flows east.")
    assert json.loads(question["text"]) == {"question": QUESTION}


def test_the_query_includes_the_selected_text(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage, with_key: None
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    found_source(ada, workspace, db_engine)
    recorder.queue(sse_fixture("stream_ask_cited"), sse_fixture("stream_ask_cited"))

    stream(ada, doc["id"], quote={"block_id": B1, "text": SELECTED})
    stream(ada, doc["id"])

    assert queries(voyage) == [[f"{SELECTED}\n\n{QUESTION}"], [QUESTION]]


def test_without_voyage_the_request_is_as_before(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, voyage: FakeVoyage
) -> None:
    # No VOYAGE_API_KEY: search can't run, so Ask reads the picked sources only.
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = two_sources(ada, workspace)
    found_source(ada, workspace, db_engine)
    recorder.queue(sse_fixture("stream_ask_cited"))

    _, events, _ = stream(ada, doc["id"], source_ids=[s["id"] for s in picked])

    assert events[-1][0] == "done"
    [message] = sent(recorder)["messages"]
    assert [part["type"] for part in message["content"]] == ["document", "document", "text", "text"]
    assert "The Danube flows east." not in recorder.requests[-1].content.decode()
    assert queries(voyage) == []


def test_found_passages_never_come_from_another_workspace(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine, with_key: None
) -> None:
    doc = new_doc(ada, ada.workspace())
    indexed(db_engine, add_source(ada, ada.workspace("Elsewhere"), "Elsewhere", "Not sent."), 0)
    recorder.queue(sse_fixture("stream_ask_cited"))

    stream(ada, doc["id"])

    assert "Not sent." not in recorder.requests[-1].content.decode()


LAKES_TEXT = "# Lakes\n\nLakes hold still water.\n\n# Ponds\n\nPonds are small."


@pytest.mark.parametrize("history", [[], [{"question": "First?", "answer": "First answer."}]])
def test_each_document_index_maps_to_its_own_source_across_picked_and_found(
    ada: Person,
    recorder: ClaudeRecorder,
    db_engine: Engine,
    with_key: None,
    history: list[dict[str, str]],
) -> None:
    # document_index counts every document in the request, across messages: the two
    # picked sources (0, 1) in the first message, then the found chunks in rank order
    # (2, 3) in the current question's message.
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    picked = two_sources(ada, workspace)
    made = add_source(ada, workspace, "Lakes", LAKES_TEXT)
    lakes = dict(ada.request("GET", f"/stacks/{made['id']}").json())
    rivers = found_source(ada, workspace, db_engine)
    index_one_chunk(db_engine, lakes["chunks"][0]["id"], 2)
    recorder.queue(
        blocks_stream(
            ("cited", "Lakes.", 3, 0, 1),
            ("cited", "Second picked.", 1, 1, 2),
            ("cited", "Rivers.", 2, 0, 1),
            ("cited", "First picked.", 0, 0, 2),
        )
    )

    _, events, _ = stream(ada, doc["id"], source_ids=[s["id"] for s in picked], history=history)

    name, done = events[-1]
    assert name == "done"

    def found_citation(source: dict[str, Any], text_: str, chunk: int) -> dict[str, Any]:
        part = source["chunks"][chunk]
        return {
            "source_id": source["id"],
            "source_title": source["title"],
            "chunk_ids": [part["id"]],
            "start": part["start"],
            "end": part["end"],
            "excerpt": text_[part["start"] : part["end"]],
        }

    assert done["citations"] == [
        found_citation(lakes, LAKES_TEXT, 0),
        expected_citation(picked[1], 1, 2),
        found_citation(rivers, FOUND_TEXT, 1),
        expected_citation(picked[0], 0, 2),
    ]
    assert [s["citations"] for s in done["segments"]] == [[0], [1], [2], [3]]
