"""Searching a workspace's Stacks by meaning (needs a migrated Postgres with pgvector).

Vectors are written straight into the chunks, and Voyage is faked at the HTTP
boundary (tests/voyage_fakes.py), answering every query with a fixed vector.
Nothing here touches the network.
"""

import hashlib
import logging
import uuid
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session, col, delete, select

from app.auth import JwksCache, get_jwks_cache
from app.db.models import StacksChunk, StacksSource, User, Workspace
from app.main import app
from app.services import stacks_search
from app.services.stacks_embeddings import DIMENSIONS, MODEL
from app.services.stacks_search import SEARCH_LIMIT, SEARCH_TIMEOUT, Found

from .auth_helpers import SETTINGS, FakeJwksEndpoint, SigningKey
from .people import Person
from .voyage_fakes import PROVIDER_SECRET, FakeVoyage

pytestmark = pytest.mark.integration

QUERY = "How do rivers reach the sea?"
QUERY_VECTOR = [1.0] + [0.0] * (DIMENSIONS - 1)


def near(rank: int) -> list[float]:
    """A vector whose cosine distance to QUERY_VECTOR grows with rank."""
    return [1.0, rank * 0.1] + [0.0] * (DIMENSIONS - 2)


@pytest.fixture
def tag(db_engine: Engine) -> Iterator[str]:
    value = uuid.uuid4().hex[:12]
    yield value
    with Session(db_engine) as session:
        user_ids = select(User.id).where(col(User.email).like(f"%{value}%"))
        session.exec(delete(Workspace).where(col(Workspace.user_id).in_(user_ids)))
        session.exec(delete(User).where(col(User.email).like(f"%{value}%")))
        session.commit()


KEY = SigningKey(kid="key-1")


@pytest.fixture
def client(db_engine: Engine) -> Iterator[TestClient]:
    cache = JwksCache(SETTINGS.jwks_url, fetcher=FakeJwksEndpoint(keys=[KEY]))
    app.dependency_overrides[get_jwks_cache] = lambda: cache
    yield TestClient(app)
    app.dependency_overrides.clear()


def person(client: TestClient, tag: str, who: str) -> Person:
    return Person(client, KEY.token(sub=f"{who}-{tag}", email=f"{who}-{tag}@example.com"))


@pytest.fixture
def voyage(monkeypatch: pytest.MonkeyPatch) -> FakeVoyage:
    monkeypatch.setenv("VOYAGE_API_KEY", "test-only")
    return FakeVoyage(query_vector=QUERY_VECTOR)


def workspace_id(db_engine: Engine, who: Person, name: str = "Research") -> int:
    public_id = uuid.UUID(who.workspace(name))
    with Session(db_engine) as session:
        return session.exec(select(Workspace.id).where(Workspace.public_id == public_id)).one()


def put_source(
    db_engine: Engine,
    workspace: int,
    title: str,
    vectors: list[list[float] | None],
    model: str | None = MODEL,
) -> tuple[int, uuid.UUID, list[uuid.UUID]]:
    """A source with one chunk per vector; returns its id, public id and chunk ids."""
    texts = [f"{title} chunk {n}." for n in range(len(vectors))]
    whole = "\n\n".join(texts)
    with Session(db_engine) as session:
        source = StacksSource(
            workspace_id=workspace,
            kind="text",
            title=title,
            text=whole,
            content_hash=hashlib.sha256(whole.encode()).hexdigest(),
        )
        session.add(source)
        session.flush()
        assert source.id is not None
        chunks = []
        start = 0
        for position, (piece, vector) in enumerate(zip(texts, vectors, strict=True)):
            chunk = StacksChunk(
                source_id=source.id,
                position=position,
                start=start,
                end=start + len(piece),
                text=piece,
                content_hash=hashlib.sha256(piece.encode()).hexdigest(),
                embedding=vector,
                embedding_model=model if vector is not None else None,
            )
            start += len(piece) + 2
            chunks.append(chunk)
        session.add_all(chunks)
        session.commit()
        return source.id, source.public_id, [chunk.public_id for chunk in chunks]


def search(
    db_engine: Engine,
    workspace: int,
    voyage: FakeVoyage | None,
    query: str = QUERY,
    exclude: set[int] | None = None,
    transport: httpx.BaseTransport | None = None,
) -> list[Found]:
    with Session(db_engine) as session:
        return stacks_search.search(
            session,
            workspace,
            query,
            exclude_source_ids=exclude or set(),
            transport=transport or (voyage.transport() if voyage else None),
        )


def test_returns_the_closest_chunks_in_rank_order_at_most_8(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    order = [7, 2, 9, 0, 5, 3, 8, 1, 6, 4]
    _, source_public_id, chunk_ids = put_source(
        db_engine, workspace, "Rivers", [near(rank) for rank in order]
    )

    found = search(db_engine, workspace, voyage)

    assert SEARCH_LIMIT == 8
    by_rank = sorted(range(len(order)), key=lambda i: order[i])
    assert [f.chunk_id for f in found] == [chunk_ids[i] for i in by_rank[:8]]
    first = found[0]
    assert first.source_id == source_public_id
    assert first.source_title == "Rivers"
    closest = by_rank[0]
    assert first.text == f"Rivers chunk {closest}."
    # Each chunk is 15 code points, with a blank line between chunks.
    assert (first.start, first.end) == (17 * closest, 17 * closest + 15)
    assert first.content_hash == hashlib.sha256(first.text.encode()).hexdigest()


def test_searches_only_the_docs_own_workspace(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    ada = person(client, tag, "ada")
    own = workspace_id(db_engine, ada)
    others = [
        workspace_id(db_engine, ada, "Elsewhere"),
        workspace_id(db_engine, person(client, tag, "bob")),
    ]
    _, _, mine = put_source(db_engine, own, "Mine", [near(5)])
    for other in others:
        put_source(db_engine, other, "Closer", [near(0), near(0)])

    found = search(db_engine, own, voyage)

    assert [f.chunk_id for f in found] == mine


def test_skips_excluded_sources(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    picked, _, _ = put_source(db_engine, workspace, "Picked", [near(0)])
    _, _, rest = put_source(db_engine, workspace, "Rest", [near(3)])

    found = search(db_engine, workspace, voyage, exclude={picked})

    assert [f.chunk_id for f in found] == rest


def test_skips_chunks_with_no_vector_or_another_models_vector(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    put_source(db_engine, workspace, "Unindexed", [None])
    put_source(db_engine, workspace, "Old model", [near(0)], model="voyage-old")
    _, _, current = put_source(db_engine, workspace, "Current", [near(4)])

    found = search(db_engine, workspace, voyage)

    assert [f.chunk_id for f in found] == current


def test_calls_voyage_once_as_a_query_with_the_text_cut_to_2000_code_points(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    put_source(db_engine, workspace, "Rivers", [near(1)])

    search(db_engine, workspace, voyage, query="  \n" + "é" * 2500 + "  ")

    assert voyage.input_types == ["query"]
    assert voyage.sent_texts == ["é" * 2000]
    assert voyage.requests[0]["model"] == MODEL


def test_nothing_searchable_means_no_voyage_call_and_no_result(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    picked, _, _ = put_source(db_engine, workspace, "Picked", [near(0)])
    put_source(db_engine, workspace, "Unindexed", [None])

    assert search(db_engine, workspace, voyage, exclude={picked}) == []
    assert search(db_engine, workspace, voyage, query="   ") == []
    assert voyage.requests == []


def _timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("timed out", request=request)


def _invalid_json(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, text=f"not json {PROVIDER_SECRET}")


@pytest.mark.parametrize(
    "failure, logged",
    [
        ("no_key", "EmbeddingsNotConfigured"),
        ("http_500", "EmbeddingError"),
        ("timeout", "EmbeddingError"),
        ("invalid_json", "EmbeddingError"),
    ],
)
def test_a_voyage_failure_gives_no_result_and_logs_only_the_class(
    client: TestClient,
    tag: str,
    db_engine: Engine,
    voyage: FakeVoyage,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
    logged: str,
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    put_source(db_engine, workspace, "Rivers", [near(1)])
    transport: httpx.BaseTransport | None = None
    if failure == "no_key":
        monkeypatch.delenv("VOYAGE_API_KEY")
    elif failure == "http_500":
        voyage.fail_all = 500
    elif failure == "timeout":
        transport = httpx.MockTransport(_timeout)
    else:
        transport = httpx.MockTransport(_invalid_json)
    caplog.set_level(logging.DEBUG)

    assert search(db_engine, workspace, voyage, transport=transport) == []

    assert logged in caplog.text
    for secret in (QUERY, PROVIDER_SECRET, "test-only", "Rivers chunk"):
        assert secret not in caplog.text


def test_a_lone_surrogate_in_the_query_gives_no_result_and_no_voyage_call(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    put_source(db_engine, workspace, "Rivers", [near(1)])

    assert search(db_engine, workspace, voyage, query="rivers \ud800") == []
    assert voyage.requests == []


def test_holds_no_database_connection_during_the_voyage_call(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    _, _, chunks = put_source(db_engine, workspace, "Rivers", [near(1)])
    checked_out: list[int] = []
    voyage.on_request = lambda _n: checked_out.append(db_engine.pool.checkedout())  # type: ignore[attr-defined]

    found = search(db_engine, workspace, voyage)

    assert checked_out == [0]
    assert [f.chunk_id for f in found] == chunks


def test_the_query_waits_at_most_the_search_timeout(
    client: TestClient, tag: str, db_engine: Engine, voyage: FakeVoyage
) -> None:
    workspace = workspace_id(db_engine, person(client, tag, "ada"))
    put_source(db_engine, workspace, "Rivers", [near(1)])
    seen: list[Any] = []

    def serve(request: httpx.Request) -> httpx.Response:
        seen.append(request.extensions["timeout"]["read"])
        return voyage.serve(request)

    search(db_engine, workspace, voyage, transport=httpx.MockTransport(serve))

    assert seen == [SEARCH_TIMEOUT] and SEARCH_TIMEOUT == 10.0
