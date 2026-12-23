"""Accepting and rejecting Compose's proposed changes, and doc history (needs a migrated Postgres).

Most tests store proposed changes directly in the database, so no Claude
response is needed. One test proposes through Compose with the recorded
fixture and then accepts.
"""

import threading
import time
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, text
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import ComposeSession, Doc, DocVersion, ProposedChange, User, Workspace
from app.main import app
from app.services.anchors import anchor_at
from app.services.api_keys import KeyBox, get_key_box
from app.services.claude import get_claude_client_factory

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .claude_fakes import ClaudeRecorder, fixture, sse_fixture
from .people import Person

pytestmark = pytest.mark.integration

KEY = "sk-ant-api03-decisions-integration-not-real-0123456789Ab"
PROMPT = "Tighten the intro."

B1 = "0b6e1f2a-0000-4000-8000-000000000001"
B2 = "0b6e1f2a-0000-4000-8000-000000000002"
B3 = "0b6e1f2a-0000-4000-8000-000000000003"
INTRO = (
    "# Intro\n\nQuire keeps your sources in Stacks. "
    "It has many, many features, described here at length.\n\nRead on."
)
QUOTE = "It has many, many features, described here at length."
BLOCKS = [
    {"id": B1, "type": "text", "markdown": INTRO},
    {"id": B2, "type": "text", "markdown": "## Ask\n\nAsk about them in the margin."},
    {"id": B3, "type": "image", "src": "https://example.com/chart.png", "alt": "A chart"},
]

STALE = "This doc changed since you opened it. Reload to see the latest version."
NO_LONGER_FITS = "This change no longer fits the doc. Reject it, or ask Compose again."
ALREADY_DECIDED = "This change was already accepted or rejected."
CHANGE_NOT_FOUND = "Change not found"


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    """A marker for this test's users. Their workspaces (and everything in them) go after."""
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
        session.exec(delete(Workspace).where(col(Workspace.user_id).in_(user_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{value}%")))
        session.commit()


@pytest.fixture
def signing_key() -> SigningKey:
    return SigningKey(kid="key-1")


@pytest.fixture
def recorder() -> ClaudeRecorder:
    return ClaudeRecorder()


@pytest.fixture
def client(
    signing_key: SigningKey, recorder: ClaudeRecorder, db_engine: Engine
) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[signing_key]))
    box = KeyBox([Fernet.generate_key()])
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    app.dependency_overrides[get_key_box] = lambda: box
    app.dependency_overrides[get_claude_client_factory] = lambda: recorder.client
    yield TestClient(app)
    app.dependency_overrides.clear()


def person(client: TestClient, signing_key: SigningKey, tag: str, who: str) -> Person:
    return Person(client, signing_key.token(sub=f"{who}-{tag}", email=f"{who}-{tag}@example.com"))


@pytest.fixture
def ada(client: TestClient, signing_key: SigningKey, tag: str) -> Person:
    return person(client, signing_key, tag, "ada")


@pytest.fixture
def bob(client: TestClient, signing_key: SigningKey, tag: str) -> Person:
    return person(client, signing_key, tag, "bob")


def new_doc(who: Person) -> dict[str, Any]:
    return who.create_doc(who.workspace(), {"title": "Notes", "blocks": BLOCKS})


def edit(block_id: str, markdown: str, quote: str, replacement: str) -> dict[str, Any]:
    start = markdown.index(quote)
    anchor = anchor_at(uuid.UUID(block_id), markdown, start, start + len(quote))
    return {"kind": "edit_text", "anchor": anchor.model_dump(mode="json"), "markdown": replacement}


def insert(after: str | None, markdown: str, block_id: str | None = None) -> dict[str, Any]:
    return {
        "kind": "insert_block",
        "after_block_id": after,
        "block": {"id": block_id or str(uuid.uuid4()), "type": "text", "markdown": markdown},
    }


def remove(block_id: str) -> dict[str, Any]:
    return {"kind": "delete_block", "block_id": block_id}


def propose(
    engine: Engine,
    doc: dict[str, Any],
    *payloads: dict[str, Any],
    summaries: list[str] | None = None,
    prompt: str = PROMPT,
) -> list[str]:
    """Store proposed changes for `doc` in one new session, as Compose would. Returns their ids."""
    with Session(engine) as session:
        row = session.exec(select(Doc).where(Doc.public_id == uuid.UUID(doc["id"]))).one()
        workspace = session.exec(select(Workspace).where(Workspace.id == row.workspace_id)).one()
        assert row.id is not None and workspace.id is not None
        compose_session = ComposeSession(
            workspace_id=workspace.id, doc_id=row.id, user_id=workspace.user_id
        )
        session.add(compose_session)
        session.flush()
        assert compose_session.id is not None
        changes = [
            ProposedChange(
                session_id=compose_session.id,
                doc_id=row.id,
                position=position,
                kind=payload["kind"],
                change=payload,
                summary=summaries[position] if summaries else f"Change {position}",
                prompt=prompt,
                model="claude-opus-5-5",
                sources=[],
                base_revision=row.revision,
            )
            for position, payload in enumerate(payloads)
        ]
        session.add_all(changes)
        session.commit()
        return [str(change.public_id) for change in changes]


def accept(who: Person, change_id: str, revision: int) -> Any:
    return who.request("POST", f"/compose/changes/{change_id}/accept", {"revision": revision})


def reject(who: Person, change_id: str) -> Any:
    return who.request("POST", f"/compose/changes/{change_id}/reject")


def get_doc(who: Person, doc_id: str) -> dict[str, Any]:
    response = who.request("GET", f"/docs/{doc_id}")
    assert response.status_code == 200, response.text
    return dict(response.json())


def history(who: Person, doc_id: str) -> list[dict[str, Any]]:
    response = who.request("GET", f"/docs/{doc_id}/history")
    assert response.status_code == 200, response.text
    return list(response.json())


def status_of(engine: Engine, change_id: str) -> str:
    with Session(engine) as session:
        return session.exec(
            select(ProposedChange.status).where(ProposedChange.public_id == uuid.UUID(change_id))
        ).one()


def markdown_of(doc: dict[str, Any], block_id: str) -> str:
    return next(block["markdown"] for block in doc["blocks"] if block["id"] == block_id)


def test_accepting_an_edit_changes_the_text_and_records_history(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(
        db_engine,
        doc,
        edit(B1, INTRO, QUOTE, "It builds read-first docs."),
        summaries=["Intro shortened"],
    )

    response = accept(ada, change_id, doc["revision"])

    assert response.status_code == 200, response.text
    result = response.json()
    expected = INTRO.replace(QUOTE, "It builds read-first docs.")
    assert result["doc"]["revision"] == doc["revision"] + 1
    assert markdown_of(result["doc"], B1) == expected
    assert result["doc"]["blocks"][1:] == doc["blocks"][1:]
    assert result["doc"] == get_doc(ada, doc["id"])
    assert result["change"]["id"] == change_id
    assert result["change"]["status"] == "accepted"
    assert result["change"]["decided_at"] is not None

    [entry] = history(ada, doc["id"])
    assert entry["revision"] == doc["revision"] + 1
    assert entry["kind"] == "compose"
    assert entry["prompt"] == PROMPT
    assert entry["summary"] == "Intro shortened"
    assert set(entry) == {"id", "revision", "kind", "prompt", "summary", "created_at"}

    with Session(db_engine) as session:
        version = session.exec(
            select(DocVersion).where(DocVersion.public_id == uuid.UUID(entry["id"]))
        ).one()
        change = session.exec(
            select(ProposedChange).where(ProposedChange.public_id == uuid.UUID(change_id))
        ).one()
        assert version.proposed_change_id == change.id
        assert version.change["kind"] == "edit_text"
        assert version.change["markdown"] == "It builds read-first docs."


def test_accept_needs_the_current_revision(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, QUOTE, "Short."))
    moved = ada.request("PATCH", f"/docs/{doc['id']}", {"title": "Renamed"}).json()

    response = accept(ada, change_id, doc["revision"])

    assert response.status_code == 409
    assert response.json()["detail"] == STALE
    assert get_doc(ada, doc["id"]) == moved
    assert status_of(db_engine, change_id) == "proposed"
    assert history(ada, doc["id"]) == []


def test_accept_needs_a_revision(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B3))

    for body in (None, {}, {"revision": 0}, {"revision": "1"}):
        response = ada.request("POST", f"/compose/changes/{change_id}/accept", body)
        assert response.status_code == 422, body

    assert status_of(db_engine, change_id) == "proposed"


def test_accept_reanchors_after_an_edit_elsewhere(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, QUOTE, "Short."))
    edited_intro = INTRO.replace("# Intro\n\n", "# Intro\n\nA new opening line.\n\n")
    blocks = [{**BLOCKS[0], "markdown": edited_intro}, *BLOCKS[1:]]
    moved = ada.request(
        "PATCH", f"/docs/{doc['id']}", {"blocks": blocks, "revision": doc["revision"]}
    ).json()

    response = accept(ada, change_id, moved["revision"])

    assert response.status_code == 200, response.text
    assert markdown_of(response.json()["doc"], B1) == edited_intro.replace(QUOTE, "Short.")


def test_accept_counts_offsets_in_code_points(ada: Person, db_engine: Engine) -> None:
    """Characters outside the BMP are one code point but two UTF-16 units."""
    text_before = "𝐐uire 🎉 keeps notes. Then more."
    doc = ada.create_doc(
        ada.workspace(), {"title": "Notes", "blocks": [{**BLOCKS[0], "markdown": text_before}]}
    )
    [change_id] = propose(db_engine, doc, edit(B1, text_before, "keeps notes.", "keeps 📚."))
    moved = ada.request(
        "PATCH",
        f"/docs/{doc['id']}",
        {"blocks": [{**BLOCKS[0], "markdown": "🙂🙂 " + text_before}], "revision": 1},
    ).json()

    response = accept(ada, change_id, moved["revision"])

    assert response.status_code == 200, response.text
    assert markdown_of(response.json()["doc"], B1) == "🙂🙂 𝐐uire 🎉 keeps 📚. Then more."


def test_accept_when_the_quote_is_gone_says_it_no_longer_fits(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, QUOTE, "Short."))
    blocks = [{**BLOCKS[0], "markdown": "# Intro\n\nRewritten by hand."}, *BLOCKS[1:]]
    moved = ada.request(
        "PATCH", f"/docs/{doc['id']}", {"blocks": blocks, "revision": doc["revision"]}
    ).json()

    response = accept(ada, change_id, moved["revision"])

    assert response.status_code == 409
    assert response.json()["detail"] == NO_LONGER_FITS
    assert status_of(db_engine, change_id) == "proposed"
    assert get_doc(ada, doc["id"]) == moved
    assert history(ada, doc["id"]) == []


def test_accept_when_the_block_is_no_longer_text_says_it_no_longer_fits(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, QUOTE, "Short."))
    blocks = [{"id": B1, "type": "widget", "widget": "quiz"}, *BLOCKS[1:]]
    moved = ada.request("PATCH", f"/docs/{doc['id']}", {"blocks": blocks}).json()

    response = accept(ada, change_id, moved["revision"])

    assert response.status_code == 409
    assert response.json()["detail"] == NO_LONGER_FITS


def test_accept_that_would_make_the_block_too_long_no_longer_fits(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    # Within the payload's own limit, but the block would pass MAX_MARKDOWN.
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, "Read on.", "x" * 200_000))

    response = accept(ada, change_id, doc["revision"])

    assert response.status_code == 409
    assert response.json()["detail"] == NO_LONGER_FITS
    assert get_doc(ada, doc["id"]) == doc


def test_two_edits_in_one_block_accept_one_after_the_other(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    ids = propose(
        db_engine,
        doc,
        edit(B1, INTRO, "Quire keeps your sources in Stacks.", "Stacks hold your sources."),
        edit(B1, INTRO, QUOTE, "It builds docs."),
    )

    revision = doc["revision"]
    for change_id in ids:
        response = accept(ada, change_id, revision)
        assert response.status_code == 200, response.text
        revision = response.json()["doc"]["revision"]

    final = get_doc(ada, doc["id"])
    assert (
        markdown_of(final, B1) == "# Intro\n\nStacks hold your sources. It builds docs.\n\nRead on."
    )
    assert final["revision"] == doc["revision"] + 2
    assert [entry["revision"] for entry in history(ada, doc["id"])] == [revision, revision - 1]


def test_insert_block_at_top_and_after_a_block(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    top, after = propose(db_engine, doc, insert(None, "Top."), insert(B2, "## Compose"))

    first = accept(ada, top, doc["revision"])
    second = accept(ada, after, first.json()["doc"]["revision"])

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    blocks = second.json()["doc"]["blocks"]
    assert [block.get("markdown") for block in blocks] == [
        "Top.",
        INTRO,
        BLOCKS[1]["markdown"],
        "## Compose",
        None,
    ]
    assert [block["id"] for block in blocks][1:3] == [B1, B2]


def test_inserting_a_block_whose_id_is_taken_gets_a_fresh_id(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, insert(B1, "Duplicate id.", block_id=B2))

    response = accept(ada, change_id, doc["revision"])

    assert response.status_code == 200, response.text
    ids = [block["id"] for block in response.json()["doc"]["blocks"]]
    assert len(ids) == len(set(ids)) == 4
    assert ids[0] == B1 and ids[2] == B2
    assert ids[1] not in {B1, B2, B3}


def test_inserting_after_a_block_that_is_gone_no_longer_fits(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    gone, after_gone = propose(db_engine, doc, remove(B2), insert(B2, "After the gone block."))
    revision = accept(ada, gone, doc["revision"]).json()["doc"]["revision"]

    response = accept(ada, after_gone, revision)

    assert response.status_code == 409
    assert response.json()["detail"] == NO_LONGER_FITS


def test_delete_block(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B3))

    response = accept(ada, change_id, doc["revision"])

    assert response.status_code == 200, response.text
    assert response.json()["doc"]["blocks"] == doc["blocks"][:2]


def test_history_keeps_the_block_a_delete_removed(ada: Person, db_engine: Engine) -> None:
    """Restore will need the block back, and nothing else keeps a copy of it."""
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B2))

    assert accept(ada, change_id, doc["revision"]).status_code == 200

    with Session(db_engine) as session:
        version = session.exec(
            select(DocVersion)
            .join(ProposedChange, col(ProposedChange.id) == DocVersion.proposed_change_id)
            .where(ProposedChange.public_id == uuid.UUID(change_id))
        ).one()
    assert version.change == {"kind": "delete_block", "block_id": B2, "block": BLOCKS[1]}


def test_deleting_a_block_that_is_gone_no_longer_fits(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    first, again = propose(db_engine, doc, remove(B3), remove(B3))
    revision = accept(ada, first, doc["revision"]).json()["doc"]["revision"]

    response = accept(ada, again, revision)

    assert response.status_code == 409
    assert response.json()["detail"] == NO_LONGER_FITS
    assert status_of(db_engine, again) == "proposed"
    assert len(history(ada, doc["id"])) == 1


@pytest.mark.parametrize(
    ("first", "second"),
    [("accept", "accept"), ("accept", "reject"), ("reject", "accept"), ("reject", "reject")],
)
def test_a_decided_change_cannot_be_decided_again(
    ada: Person, db_engine: Engine, first: str, second: str
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B3))

    def decide(action: str) -> Any:
        if action == "accept":
            return accept(ada, change_id, get_doc(ada, doc["id"])["revision"])
        return reject(ada, change_id)

    assert decide(first).status_code == 200
    before = get_doc(ada, doc["id"])
    response = decide(second)

    assert response.status_code == 409
    assert response.json()["detail"] == ALREADY_DECIDED
    assert status_of(db_engine, change_id) == ("accepted" if first == "accept" else "rejected")
    assert get_doc(ada, doc["id"]) == before


def test_reject_leaves_the_doc_and_history_alone(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, edit(B1, INTRO, QUOTE, "Short."))

    response = reject(ada, change_id)

    assert response.status_code == 200, response.text
    assert response.json()["id"] == change_id
    assert response.json()["status"] == "rejected"
    assert response.json()["decided_at"] is not None
    assert get_doc(ada, doc["id"]) == doc
    assert history(ada, doc["id"]) == []


def test_history_is_newest_first_and_owner_only(
    ada: Person, bob: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    ids = propose(
        db_engine,
        doc,
        remove(B3),
        insert(None, "Top."),
        summaries=["Chart removed", "Top added"],
    )
    revision = doc["revision"]
    for change_id in ids:
        revision = accept(ada, change_id, revision).json()["doc"]["revision"]

    entries = history(ada, doc["id"])

    assert [entry["summary"] for entry in entries] == ["Top added", "Chart removed"]
    assert [entry["revision"] for entry in entries] == [revision, revision - 1]
    assert bob.request("GET", f"/docs/{doc['id']}/history").status_code == 404
    unknown = ada.request("GET", f"/docs/{uuid.uuid4()}/history")
    assert unknown.status_code == 404
    assert unknown.json()["detail"] == "Doc not found"


def test_another_users_change_is_not_found(ada: Person, bob: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B3))

    for response in (
        accept(bob, change_id, doc["revision"]),
        reject(bob, change_id),
        accept(ada, str(uuid.uuid4()), doc["revision"]),
        reject(ada, str(uuid.uuid4())),
    ):
        assert response.status_code == 404
        assert response.json()["detail"] == CHANGE_NOT_FOUND
    assert status_of(db_engine, change_id) == "proposed"
    assert get_doc(ada, doc["id"]) == doc


def test_deleting_the_doc_removes_its_history(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, remove(B3))
    assert accept(ada, change_id, doc["revision"]).status_code == 200

    assert ada.request("DELETE", f"/docs/{doc['id']}").status_code == 204

    with Session(db_engine) as session:
        doc_ids = select(Doc.id).where(Doc.public_id == uuid.UUID(doc["id"]))
        assert session.exec(select(Doc.id).where(Doc.public_id == uuid.UUID(doc["id"]))).all() == []
        left = session.exec(
            select(func.count(col(DocVersion.id))).where(col(DocVersion.doc_id).in_(doc_ids))
        ).one()
        assert left == 0
    assert ada.request("GET", f"/docs/{doc['id']}/history").status_code == 404


def test_concurrent_accepts_apply_once(ada: Person, db_engine: Engine) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, insert(None, "Top."))
    start = threading.Barrier(2)
    responses: list[Any] = []

    def run() -> None:
        start.wait()
        responses.append(accept(ada, change_id, doc["revision"]))

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(response.status_code for response in responses) == [200, 409]
    final = get_doc(ada, doc["id"])
    assert final["revision"] == doc["revision"] + 1
    assert [block.get("markdown") for block in final["blocks"]].count("Top.") == 1
    assert len(history(ada, doc["id"])) == 1


def test_concurrent_accepts_of_two_changes_at_one_revision_apply_one(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    ids = propose(db_engine, doc, insert(None, "Top."), remove(B3))
    start = threading.Barrier(2)
    responses: list[Any] = []

    def run(change_id: str) -> None:
        start.wait()
        responses.append(accept(ada, change_id, doc["revision"]))

    threads = [threading.Thread(target=run, args=(change_id,)) for change_id in ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(response.status_code for response in responses) == [200, 409]
    assert get_doc(ada, doc["id"])["revision"] == doc["revision"] + 1
    assert len(history(ada, doc["id"])) == 1
    assert sorted(status_of(db_engine, change_id) for change_id in ids) == ["accepted", "proposed"]


def test_compose_then_accept_end_to_end(
    ada: Person, recorder: ClaudeRecorder, db_engine: Engine
) -> None:
    recorder.queue(fixture("models_list"))
    assert ada.request("PUT", "/me/api-keys/anthropic", {"api_key": KEY}).status_code == 200
    doc = new_doc(ada)
    recorder.queue(sse_fixture("stream_compose"))
    proposed = ada.request("POST", f"/docs/{doc['id']}/compose", {"prompt": PROMPT}).json()
    edit_change, insert_change, delete_change = proposed["changes"]

    revision = doc["revision"]
    for change in (edit_change, insert_change):
        response = accept(ada, change["id"], revision)
        assert response.status_code == 200, response.text
        revision = response.json()["doc"]["revision"]
    assert reject(ada, delete_change["id"]).status_code == 200

    final = get_doc(ada, doc["id"])
    assert markdown_of(final, B1) == INTRO.replace(QUOTE, "It builds read-first docs from them.")
    assert [block["type"] for block in final["blocks"]] == ["text", "text", "text", "image"]
    assert final["blocks"][2]["markdown"].startswith("## Compose")
    assert [entry["summary"] for entry in history(ada, doc["id"])] == [
        "Compose section added",
        "Intro shortened",
    ]
    session = ada.request("GET", f"/compose/sessions/{proposed['session']['id']}").json()
    assert [c["status"] for c in session["changes"]] == ["accepted", "accepted", "rejected"]


def wait_for_a_lock_wait(engine: Engine) -> None:
    """Return once some other connection is waiting for a row lock, or fail after 10 s."""
    with engine.connect() as connection:
        for _ in range(200):
            waiting = connection.execute(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()"
                    " AND wait_event_type = 'Lock'"
                )
            ).scalar_one()
            # pg_stat_activity is read once per transaction, so look again in a new one.
            connection.rollback()
            if waiting:
                return
            time.sleep(0.05)
    pytest.fail("No request waited for the change's row lock.")


@pytest.mark.parametrize(
    ("action", "decided_meanwhile"), [("accept", "rejected"), ("reject", "accepted")]
)
def test_deciding_waits_for_a_decision_in_progress(
    ada: Person, db_engine: Engine, action: str, decided_meanwhile: str
) -> None:
    """A decision made while another is in progress sees its outcome, not the old status.

    Without the row lock an accept and a reject at once could both succeed,
    leaving the doc changed and its history recorded but the change rejected.
    """
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, insert(None, "Top."))
    responses: list[Any] = []

    def decide() -> None:
        if action == "accept":
            responses.append(accept(ada, change_id, doc["revision"]))
        else:
            responses.append(reject(ada, change_id))

    with Session(db_engine) as holder:
        held = holder.exec(
            select(ProposedChange)
            .where(ProposedChange.public_id == uuid.UUID(change_id))
            .with_for_update()
        ).one()
        thread = threading.Thread(target=decide)
        thread.start()
        wait_for_a_lock_wait(db_engine)
        held.status = decided_meanwhile
        held.decided_at = func.now()  # type: ignore[assignment]
        holder.commit()
    thread.join()

    [response] = responses
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == ALREADY_DECIDED
    assert status_of(db_engine, change_id) == decided_meanwhile
    assert get_doc(ada, doc["id"]) == doc
    assert history(ada, doc["id"]) == []


@pytest.mark.parametrize("action", ["accept", "reject"])
# FOR UPDATE is what deleting the doc takes; FOR SHARE is what `propose` takes
# while it writes changes. A decision that took only a share lock on the doc
# would pass the first and then, accepting, have to upgrade it for its UPDATE:
# two accepts on one doc would deadlock.
@pytest.mark.parametrize("held", ["UPDATE", "SHARE"])
def test_deciding_a_change_locks_the_doc_first(
    ada: Person, db_engine: Engine, action: str, held: str
) -> None:
    """A decision locks the doc before the change, the same order as deleting the doc.

    Deleting a doc locks it and then its changes (the cascade). If a decision
    locked the change first and the doc second, the two could deadlock.
    """
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, insert(None, "Top."))
    responses: list[Any] = []

    def decide() -> None:
        if action == "accept":
            responses.append(accept(ada, change_id, doc["revision"]))
        else:
            responses.append(reject(ada, change_id))

    with db_engine.connect() as holder:
        holder.execute(
            text(f"SELECT 1 FROM doc WHERE public_id = :id FOR {held}"), {"id": doc["id"]}
        )
        thread = threading.Thread(target=decide)
        thread.start()
        try:
            wait_for_a_lock_wait(db_engine)
            # While the decision waits for the doc, it must not hold the change.
            with db_engine.connect() as probe:
                probe.execute(
                    text("SELECT 1 FROM proposed_change WHERE public_id = :id FOR UPDATE NOWAIT"),
                    {"id": change_id},
                ).one()
                probe.rollback()
        finally:
            holder.rollback()
            thread.join()

    [response] = responses
    assert response.status_code == 200, response.text
    assert status_of(db_engine, change_id) == ("accepted" if action == "accept" else "rejected")


def test_accept_waiting_on_a_doc_delete_finds_the_change_gone(
    ada: Person, db_engine: Engine
) -> None:
    doc = new_doc(ada)
    [change_id] = propose(db_engine, doc, insert(None, "Top."))
    responses: list[Any] = []

    def decide() -> None:
        responses.append(accept(ada, change_id, doc["revision"]))

    with db_engine.connect() as deleter:
        deleter.execute(text("DELETE FROM doc WHERE public_id = :id"), {"id": doc["id"]})
        thread = threading.Thread(target=decide)
        thread.start()
        try:
            wait_for_a_lock_wait(db_engine)
            deleter.commit()
        finally:
            deleter.rollback()
            thread.join()

    [response] = responses
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == CHANGE_NOT_FOUND
