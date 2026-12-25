"""Offline Voyage wire-contract tests; payloads use synthetic text and vectors."""

import json

import httpx
import pytest

from app.services.stacks_embeddings import EmbeddingError, EmbeddingsNotConfigured, embed


def row(index, value=0.25):
    return {"index": index, "embedding": [value] * 1024}


def response(rows):
    return {"model": "voyage-4-lite", "data": rows}


@pytest.fixture(autouse=True)
def fake_key(monkeypatch):
    monkeypatch.setenv("VOYAGE_API_KEY", "test-only")


@pytest.mark.parametrize("kind", ["query", "document"])
def test_embeds_in_input_order(kind):
    def serve(request):
        assert request.method == "POST"
        assert str(request.url) == "https://api.voyageai.com/v1/embeddings"
        assert request.headers["Authorization"] == "Bearer test-only"
        assert json.loads(request.content) == {
            "model": "voyage-4-lite",
            "input": ["one", "two"],
            "input_type": kind,
            "truncation": False,
            "output_dimension": 1024,
            "output_dtype": "float",
        }
        return httpx.Response(200, json=response([row(1, 0.2), row(0, 0.1)]))

    assert embed(["one", "two"], input_type=kind, transport=httpx.MockTransport(serve)) == [
        [0.1] * 1024,
        [0.2] * 1024,
    ]


@pytest.mark.parametrize(
    "texts, kind",
    [
        ([], "query"),
        ("abc", "query"),
        ([" "], "document"),
        (["x" * 2001], "query"),
        (["x"] * 33, "document"),
        (["ok"], "other"),
    ],
)
def test_bad_input_never_sent(texts, kind):
    with pytest.raises(ValueError):
        embed(texts, input_type=kind, transport=httpx.MockTransport(lambda r: pytest.fail("sent")))


@pytest.mark.parametrize("key", [None, "", "bad\nvalue", "nonascii-è"])
def test_invalid_credentials_never_sent(monkeypatch, key):
    if key is None:
        monkeypatch.delenv("VOYAGE_API_KEY")
    else:
        monkeypatch.setenv("VOYAGE_API_KEY", key)
    with pytest.raises(EmbeddingError, match="VOYAGE_API_KEY"):
        embed(
            ["hi"], input_type="query", transport=httpx.MockTransport(lambda r: pytest.fail("sent"))
        )


@pytest.mark.parametrize("key", [None, "", "   "])
def test_missing_key_raises_not_configured(monkeypatch, key):
    # The index tells "no key on this server" apart from a Voyage failure.
    if key is None:
        monkeypatch.delenv("VOYAGE_API_KEY")
    else:
        monkeypatch.setenv("VOYAGE_API_KEY", key)
    with pytest.raises(EmbeddingsNotConfigured) as exc:
        embed(
            ["hi"],
            input_type="document",
            transport=httpx.MockTransport(lambda r: pytest.fail("sent")),
        )
    assert isinstance(exc.value, EmbeddingError)


@pytest.mark.parametrize(
    "payload",
    [
        {},
        response([]),
        response([row(0), row(0)]),
        response([row(True)]),
        response([row(-1)]),
        response([row(1)]),
        response([{"index": 0, "embedding": [1]}]),
        response([row(0, True)]),
        response([row(0, "0.5")]),
        response([row(0, 0)]),
        {"model": "other", "data": [row(0)]},
    ],
)
def test_malformed_provider_response(payload):
    with pytest.raises(EmbeddingError, match="invalid response"):
        embed(
            ["one"],
            input_type="query",
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json=payload)),
        )


@pytest.mark.parametrize("failure", ["timeout", 307, 401, 429, 500, "invalid-json", "nonfinite"])
def test_failures_are_safe_and_not_retried(failure):
    calls = []

    def serve(request):
        calls.append(request)
        if failure == "timeout":
            raise httpx.ReadTimeout("sensitive-from-provider")
        if failure == "invalid-json":
            return httpx.Response(200, text="sensitive-from-provider")
        if failure == "nonfinite":
            return httpx.Response(200, content=json.dumps(response([row(0, float("nan"))])))
        return httpx.Response(
            failure, text="sensitive-from-provider", headers={"Location": "https://other.invalid/"}
        )

    with pytest.raises(EmbeddingError) as exc:
        embed(
            ["sensitive-from-source"], input_type="document", transport=httpx.MockTransport(serve)
        )
    assert len(calls) == 1
    assert all(
        secret not in str(exc.value)
        for secret in ["sensitive-from-provider", "sensitive-from-source", "test-only"]
    )


@pytest.mark.parametrize("timeout, expected", [(None, 30.0), (10.0, 10.0)])
def test_the_timeout_argument_reaches_the_http_client(timeout, expected):
    seen = []

    def serve(request):
        seen.append(request.extensions["timeout"])
        return httpx.Response(200, json=response([row(0)]))

    extra = {} if timeout is None else {"timeout": timeout}
    embed(["hi"], input_type="query", transport=httpx.MockTransport(serve), **extra)

    assert seen == [{"connect": 5.0, "read": expected, "write": expected, "pool": expected}]
