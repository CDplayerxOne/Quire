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

Then write the fixture by hand from `headers.txt` and `body.json`:

- keep `status`, `content-type` and `request-id` (replace the id with
  `req_fixture_<file name>`), and drop every other header, including cookies
  and organization ids;
- keep the body, trimmed to what the tests need (one model in a list), with
  any organization or workspace id removed;
- delete `headers.txt` and `body.json`.

The `anthropic-version` header matches what the pinned SDK sends
(`anthropic._constants.ANTHROPIC_API_VERSION`).
