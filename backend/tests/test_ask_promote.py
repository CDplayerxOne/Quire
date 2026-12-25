"""Promoting an Ask answer into the doc, through the HTTP API (needs a migrated Postgres).

`POST /docs/{id}/ask/promote` turns an answer into one proposed insert, which
is reviewed and accepted like any Compose change. Claude isn't called.
"""

# The tests take test_compose's fixtures by name, which ruff reads as redefinitions.
# ruff: noqa: F811

import logging
import re
import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, select

from app.db.models import ComposeSession, ProposedChange
from app.services.compose import promoted_markdown

from .auth_helpers import SigningKey
from .claude_fakes import ClaudeRecorder
from .people import Person
from .test_compose import (  # noqa: F401 (fixtures)
    B1,
    B2,
    B3,
    ada,
    add_source,
    bob,
    client,
    new_doc,
    person,
    recorder,
    signing_key,
    tag,
)

pytestmark = pytest.mark.integration

QUESTION = "What does Stacks hold?"
ANSWER = "Stacks holds the sources you add.\n\nEach is split into chunks."
MODEL = "claude-test-model"
TARGET_GONE = (
    "The text this answer was about isn't in this doc any more. Reload the doc, then ask again."
)
MESSAGE = "Promoted from Ask. Accept or reject it in the doc."
SOURCE_ONE = "# Holding\n\nStacks holds the sources you add.\n\n# Splitting\n\nOne more part."
SOURCE_TWO = "# Chunks\n\nEach source is split into chunks.\n\n# Hashes\n\nEach has a hash."


def promote_path(doc_id: str) -> str:
    return f"/docs/{doc_id}/ask/promote"


def promote(who: Person, doc_id: str, **body: Any) -> Any:
    request = {
        "question": QUESTION,
        "answer": ANSWER,
        "citations": [],
        "after_block_id": B1,
        "model": MODEL,
        **body,
    }
    return who.request("POST", promote_path(doc_id), request)


def read_source(who: Person, workspace: str, title: str, text: str) -> dict[str, Any]:
    made = add_source(who, workspace, title, text)
    read = who.request("GET", f"/stacks/{made['id']}").json()
    assert len(read["chunks"]) == 2
    return dict(read)


def cite(source: dict[str, Any], *indexes: int) -> dict[str, Any]:
    return {
        "source_id": source["id"],
        "chunk_ids": [source["chunks"][index]["id"] for index in indexes],
    }


def block_source(source: dict[str, Any], index: int) -> dict[str, Any]:
    chunk = source["chunks"][index]
    return {
        "chunk_id": chunk["id"],
        "source_id": source["id"],
        "content_hash": chunk["content_hash"],
    }


def test_proposes_one_insert_after_the_block_quoting_the_answer_with_its_chunks(
    ada: Person, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    one = read_source(ada, workspace, "First", SOURCE_ONE)
    two = read_source(ada, workspace, "Second", SOURCE_TWO)

    response = promote(ada, doc["id"], citations=[cite(one, 0), cite(two, 0, 1), cite(one, 0)])

    assert response.status_code == 201, response.text
    result = response.json()
    assert result["message"] == MESSAGE
    assert result["session"]["doc_id"] == doc["id"]
    [change] = result["changes"]
    assert change["kind"] == "insert_block"
    assert change["summary"] == "Promoted from Ask"
    assert change["prompt"] == QUESTION
    assert change["status"] == "proposed"
    assert change["base_revision"] == doc["revision"]
    payload = change["change"]
    assert payload["after_block_id"] == B1
    block = payload["block"]
    assert block["type"] == "text"
    assert block["id"] not in {B1, B2, B3}
    assert block["markdown"] == promoted_markdown(QUESTION, ANSWER)
    # In citation order, each chunk once.
    assert block["sources"] == [block_source(one, 0), block_source(two, 0), block_source(two, 1)]

    with Session(db_engine) as session:
        stored = session.exec(
            select(ProposedChange).where(ProposedChange.public_id == uuid.UUID(change["id"]))
        ).one()
        assert stored.model == MODEL
        assert stored.sources == sorted(
            (
                {"id": one["id"], "content_hash": one["content_hash"]},
                {"id": two["id"], "content_hash": two["content_hash"]},
            ),
            key=lambda item: item["id"],
        )


def test_a_null_after_block_id_inserts_at_the_top(ada: Person) -> None:
    doc = new_doc(ada)

    response = promote(ada, doc["id"], after_block_id=None)

    assert response.status_code == 201, response.text
    [change] = response.json()["changes"]
    assert change["change"]["after_block_id"] is None
    accepted = ada.request(
        "POST", f"/compose/changes/{change['id']}/accept", {"revision": doc["revision"]}
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["doc"]["blocks"][0]["id"] == change["change"]["block"]["id"]


def test_the_doc_is_unchanged_until_accepted_then_gets_the_block_and_history(
    ada: Person,
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    one = read_source(ada, workspace, "First", SOURCE_ONE)

    [change] = promote(ada, doc["id"], citations=[cite(one, 1)]).json()["changes"]

    assert ada.request("GET", f"/docs/{doc['id']}").json() == doc
    assert ada.request("GET", f"/docs/{doc['id']}/history").json() == []

    accepted = ada.request(
        "POST", f"/compose/changes/{change['id']}/accept", {"revision": doc["revision"]}
    )

    assert accepted.status_code == 200, accepted.text
    blocks = accepted.json()["doc"]["blocks"]
    assert [block["id"] for block in blocks][:2] == [B1, change["change"]["block"]["id"]]
    assert blocks[1]["markdown"] == promoted_markdown(QUESTION, ANSWER)
    assert blocks[1]["sources"] == [block_source(one, 1)]
    [entry] = ada.request("GET", f"/docs/{doc['id']}/history").json()
    assert entry["prompt"] == QUESTION
    assert entry["summary"] == "Promoted from Ask"
    assert entry["kind"] == "compose"


def test_works_without_a_saved_claude_key_and_calls_no_claude(
    client: TestClient, signing_key: SigningKey, tag: str, recorder: ClaudeRecorder
) -> None:
    cy = person(client, signing_key, tag, "cy")
    doc = new_doc(cy)

    response = promote(cy, doc["id"])

    assert response.status_code == 201, response.text
    assert recorder.requests == []


def test_chunks_from_another_workspace_or_another_source_are_dropped(
    ada: Person, bob: Person, db_engine: Engine
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    mine = read_source(ada, workspace, "Mine", SOURCE_ONE)
    other_workspace = read_source(ada, ada.workspace("Other"), "Elsewhere", SOURCE_TWO)
    bobs = read_source(bob, bob.workspace(), "Bob's", SOURCE_TWO)
    mixed = {"source_id": mine["id"], "chunk_ids": [other_workspace["chunks"][0]["id"]]}

    response = promote(
        ada,
        doc["id"],
        citations=[
            cite(other_workspace, 0),
            cite(bobs, 1),
            mixed,
            {"source_id": str(uuid.uuid4()), "chunk_ids": [str(uuid.uuid4())]},
            cite(mine, 0),
        ],
    )

    assert response.status_code == 201, response.text
    text = response.text
    for foreign in (other_workspace, bobs):
        assert foreign["id"] not in text
        for chunk in foreign["chunks"]:
            assert chunk["id"] not in text
    [change] = response.json()["changes"]
    assert change["change"]["block"]["sources"] == [block_source(mine, 0)]
    with Session(db_engine) as session:
        stored = session.exec(
            select(ProposedChange).where(ProposedChange.public_id == uuid.UUID(change["id"]))
        ).one()
        assert stored.sources == [{"id": mine["id"], "content_hash": mine["content_hash"]}]


def test_a_chunk_named_under_another_source_of_the_same_workspace_is_dropped(
    ada: Person,
) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    one = read_source(ada, workspace, "First", SOURCE_ONE)
    two = read_source(ada, workspace, "Second", SOURCE_TWO)
    misnamed = {"source_id": one["id"], "chunk_ids": [two["chunks"][0]["id"]]}

    response = promote(ada, doc["id"], citations=[misnamed, cite(one, 1)])

    assert response.status_code == 201, response.text
    [change] = response.json()["changes"]
    assert change["change"]["block"]["sources"] == [block_source(one, 1)]
    assert two["chunks"][0]["id"] not in response.text


def test_an_answer_with_no_usable_citations_has_no_sources(ada: Person) -> None:
    doc = new_doc(ada)

    response = promote(ada, doc["id"])

    assert response.status_code == 201, response.text
    [change] = response.json()["changes"]
    assert "sources" not in change["change"]["block"]


def test_sources_are_capped_at_32_chunks(ada: Person) -> None:
    workspace = ada.workspace()
    doc = new_doc(ada, workspace)
    text = "\n\n".join(f"# Part {n}\n\nText of part {n}." for n in range(40))
    made = add_source(ada, workspace, "Long", text)
    source = ada.request("GET", f"/stacks/{made['id']}").json()
    assert len(source["chunks"]) >= 33
    citations = [
        {"source_id": source["id"], "chunk_ids": [c["id"] for c in source["chunks"][i : i + 20]]}
        for i in (0, 20)
    ]

    response = promote(ada, doc["id"], citations=citations)

    assert response.status_code == 201, response.text
    sources = response.json()["changes"][0]["change"]["block"]["sources"]
    assert [s["chunk_id"] for s in sources] == [c["id"] for c in source["chunks"][:32]]


def test_markdown_punctuation_in_question_and_answer_is_escaped(ada: Person) -> None:
    doc = new_doc(ada)
    question = "# Is **this** safe?"
    answer = '<img src=x onerror="alert(1)"> and **bold** and # heading'

    response = promote(ada, doc["id"], question=question, answer=answer)

    assert response.status_code == 201, response.text
    markdown = response.json()["changes"][0]["change"]["block"]["markdown"]
    assert markdown == (
        "> **\\# Is \\*\\*this\\*\\* safe?**\n>\n"
        '> \\<img src=x onerror="alert(1)"\\> and \\*\\*bold\\*\\* and \\# heading'
    )
    # No tag survives: every < is escaped.
    assert re.search(r"(?<!\\)<", markdown) is None


def test_a_target_block_that_is_gone_is_409(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    with Session(db_engine) as session:
        before = len(session.exec(select(ComposeSession)).all())

    response = promote(ada, doc["id"], after_block_id=str(uuid.uuid4()))

    assert response.status_code == 409
    assert response.json()["detail"] == TARGET_GONE
    with Session(db_engine) as session:
        assert len(session.exec(select(ComposeSession)).all()) == before


def test_another_users_doc_is_404(ada: Person, bob: Person) -> None:
    doc = new_doc(ada)

    response = promote(bob, doc["id"])

    assert response.status_code == 404
    assert response.json()["detail"] == "Doc not found"


def test_a_doc_that_does_not_exist_is_404(ada: Person) -> None:
    response = promote(ada, str(uuid.uuid4()))

    assert response.status_code == 404


def _citations(count: int, chunks: int = 1) -> list[dict[str, Any]]:
    return [
        {"source_id": str(uuid.uuid4()), "chunk_ids": [str(uuid.uuid4()) for _ in range(chunks)]}
        for _ in range(count)
    ]


@pytest.mark.parametrize(
    "body",
    [
        {"answer": ""},
        {"answer": "   \n "},
        {"answer": "a" * 20_001},
        {"answer": "nul \x00 here"},
        {"citations": _citations(51)},
        {"citations": _citations(1, chunks=21)},
        {"citations": _citations(1, chunks=0)},
        {"model": "gpt-5"},
        {"model": "claude-" + "a" * 58},
        {"model": "claude-Opus"},
        {"question": "nul \x00 here"},
        {"question": "  "},
        {"after_block_id": "not-a-uuid"},
        {"extra": True},
    ],
    ids=[
        "empty answer",
        "blank answer",
        "long answer",
        "nul in answer",
        "51 citations",
        "21 chunk ids",
        "no chunk ids",
        "model pattern",
        "long model",
        "model case",
        "nul in question",
        "blank question",
        "bad block id",
        "extra field",
    ],
)
def test_validation_is_422(ada: Person, body: dict[str, Any]) -> None:
    doc = new_doc(ada)

    response = promote(ada, doc["id"], **body)

    assert response.status_code == 422, response.text


def test_the_longest_answer_and_most_citations_are_accepted(ada: Person) -> None:
    doc = new_doc(ada)

    response = promote(
        ada,
        doc["id"],
        answer="a" * 20_000,
        citations=_citations(50, chunks=20),
        model="claude-" + "a" * 57,
    )

    assert response.status_code == 201, response.text


def test_logs_hold_no_question_or_answer(ada: Person, caplog: pytest.LogCaptureFixture) -> None:
    doc = new_doc(ada)
    caplog.set_level(logging.DEBUG)

    response = promote(
        ada,
        doc["id"],
        question="A secret question?",
        answer="A secret answer.",
        citations=_citations(2),
    )

    assert response.status_code == 201, response.text
    assert "secret" not in caplog.text
