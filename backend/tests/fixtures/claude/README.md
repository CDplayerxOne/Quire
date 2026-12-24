# Claude API fixtures

Responses from the Claude API that unit tests replay through
`tests/claude_fakes.py`, so no test touches the network or needs a real key.

Each file holds one HTTP response:

```json
{"status": 200, "headers": {"request-id": "..."}, "body": {...}}
```

| File | Request | Response |
|---|---|---|
| `models_list.json` | `GET /v1/models?limit=1` | 200, one model |
| `error_authentication.json` | any, with a key the API doesn't accept | 401 `authentication_error` |
| `error_permission.json` | any, with a key that may not use the resource | 403 `permission_error` |
| `error_billing.json` | any, from an account with a billing problem | 402 `billing_error` |
| `error_rate_limit.json` | any, over the key's rate limit | 429 `rate_limit_error` |
| `error_overloaded.json` | any, while the API is overloaded | 529 `overloaded_error` |
| `message_title.json` | `POST /v1/messages` (a chat title) | 200, a `thinking` block (display omitted) and a `text` block |
| `message_refusal.json` | `POST /v1/messages`, declined by a safety classifier | 200, `stop_reason: "refusal"`, empty `content` |
| `stream_reply.sse` | `POST /v1/messages` with `stream: true` | 200, server-sent events: a thinking block, three text deltas, `end_turn` |
| `stream_refusal.sse` | the same, declined before any output | 200, `message_delta` with `stop_reason: "refusal"` and `stop_details` |
| `stream_overloaded.sse` | the same, overloaded mid-stream | 200, one text delta, then an `error` event (`overloaded_error`) |
| `stream_fallback.sse` | the same with `fallbacks`, declined mid-stream and finished by the fallback model | 200, a text delta, a `fallback` block (`content_block_start`/`stop`, no deltas), then the fallback model's text and `usage.iterations` |
| `stream_compose.sse` | `POST /v1/messages` with `stream: true` and `output_config.format` (Compose) | 200, a thinking block, then the structured JSON in three text deltas: one `edit_text`, one `insert_block`, one `delete_block`, `end_turn` |
| `stream_compose_unusable.sse` | the same | 200, structured JSON whose changes name unknown block ids or quote text the doc doesn't have, `end_turn` |
| `stream_compose_max_tokens.sse` | the same, cut off | 200, the start of the JSON, then `stop_reason: "max_tokens"` |
| `stream_compose_fallback_mid_output.sse` | the same with `fallbacks`, declined mid-output and finished by the fallback model | 200, a thinking block, the start of the JSON, a `fallback` block to `claude-opus-4-8`, then the rest of the JSON in a new text block, `end_turn` |
| `stream_doc_build.sse` | `POST /v1/messages` with `stream: true`, plain markdown (the doc build) | 200, a thinking block, then a doc (`#` title, intro, two `##` sections, one with a `###`) in four text deltas that split a title and a heading mid-word, `end_turn` |
| `stream_doc_build_fallback_mid_output.sse` | the same with `fallbacks`, declined mid-output and finished by the fallback model | 200, a thinking block, the doc up to mid-sentence, a `fallback` block to `claude-opus-4-8`, then the rest of the doc in a new text block, `end_turn` |

The `.sse` files hold the raw event stream, byte for byte; `tests/claude_fakes.py`
serves them with `content-type: text/event-stream`. Their events follow the API's
documented streaming shape (`message_start`, `content_block_start`,
`content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`,
with `ping` and `error` events where the API sends them). On `claude-opus-5-5`
thinking is always on and its text is omitted by default, so a reply starts with
an empty `thinking` block that carries only a `signature_delta`.

The `stream_compose*.sse` files are synthetic: they were written in the
API's documented streaming shape, not recorded, because no real key is used to
build them. Their block ids match the doc that `tests/test_compose.py` creates.
`tests/claude_fakes.py`'s `text_stream()` builds other one-off structured
replies (invalid JSON, `schema_enforcement_failed`) in the same shape, and
`blocks_stream()` builds one block by block, with the text deltas split where
a test chooses and `fallback` blocks between them. Both are synthetic too.
`delayed()` answers with any of these after a pause, for tests of a slow call.

## Recording a fixture

Record with a throwaway key from a test workspace in the Claude Console, never a
personal or production one, and never commit the key itself.

```bash
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
curl -sS -D headers.txt "https://api.anthropic.com/v1/models?limit=1" \
  -H "Authorization: Bearer $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2026-10-21" > body.json
unset ANTHROPIC_API_KEY
```

For the 401, send a made-up key. The 402, 403, 429 and 529 bodies are hard to
produce on demand; their shape is the API's documented error format
(`{"type": "error", "error": {"type": ..., "message": ...}, "request_id": ...}`).

For a streamed fixture, `POST /v1/messages` with `"stream": true` and save the
body as it arrives (`curl -N ... > body.sse`).

Then write the fixture by hand from `headers.txt` and `body.json`:

- keep `status`, `content-type` and `request-id` (replace the id with
  `req_fixture_<file name>`), and drop every other header, including cookies
  and organization ids;
- keep the body, trimmed to what the tests need (one model in a list), with
  any organization or workspace id removed;
- delete `headers.txt` and `body.json`.

The `anthropic-version` header matches what the pinned SDK sends
(`anthropic._constants.ANTHROPIC_API_VERSION`).

## Ask (day 12)

`stream_ask_cited.sse` and `stream_ask_fallback_mid_output.sse` are synthetic,
written in the documented streaming shape for citations: answer text arrives
as `text_delta`s and each citation as a `citations_delta` on the same text
block, with a `content_block_location` (`document_index`, 0-based
`start_block_index`, exclusive `end_block_index`). `cited_text` deliberately
differs from the source text, so tests show Ask's excerpts come from its own
copy of the source. The cited fixture cites document 0's first block and
document 1's first two blocks, so the integration tests pick two sources of
two chunks each. In the fallback fixture, Opus 5.5 writes the first text
block, a `fallback` block follows, and Opus 4.8 writes the cited rest.

## Doc build fixtures (day 12)

`stream_doc_build*.sse` are synthetic too, written in the API's documented
streaming shape. Their deltas are cut mid-title and mid-heading so the tests
check that sections come out the same however the text arrives. The mid-output
fallback one continues the partial sentence, as the API does, so joining the
text blocks gives the whole doc. `text_stream()` builds other one-off docs
(no sections, `max_tokens`, oversized sections).
