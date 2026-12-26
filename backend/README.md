# Quire backend

FastAPI service with SQLModel ORM and Alembic for migrations.

## Setup

On Windows, from the `backend` directory, create and activate a virtual environment, then install dependencies:

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

On macOS or Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Create a PostgreSQL database named `rezero` with the `pgvector` extension. See the platform-specific PostgreSQL commands in the root [README.md](../README.md). Then create `.env` in this directory:

```env
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/rezero
BETTER_AUTH_URL=http://localhost:3000
VOYAGE_API_KEY=...
API_KEY_ENCRYPTION_KEYS=...
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
BUCKET_NAME=your-s3-bucket
APP_ENV=development
```

Claude calls use each user's own saved key, never one from the environment. `BETTER_AUTH_URL` is where the Next.js app (and Better Auth) runs. See [Auth](#auth) for the other auth settings, which have working defaults. `API_KEY_ENCRYPTION_KEYS` encrypts the Claude API keys people save; see [Claude API keys](#claude-api-keys) to generate one. `APP_ENV=development` turns on the interactive API documentation; leave `APP_ENV` unset in production, where `/docs`, `/redoc` and `/openapi.json` then answer `404`.

Run the migrations before starting the API: it never creates or changes tables itself, so a new or out-of-date database needs `alembic upgrade head` first. On Windows:

```powershell
alembic upgrade head
```

On macOS or Linux, activate the environment first if it is not already active:

```bash
source .venv/bin/activate
alembic upgrade head
```

## Run locally

```powershell
.venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --port 8000
```

On macOS or Linux:

```bash
source .venv/bin/activate
uvicorn app.main:app --reload --port 8000
```

The API is available at `http://localhost:8000`, with a health check at `http://localhost:8000/health` and, when `APP_ENV=development`, interactive documentation at `http://localhost:8000/docs`.

## Auth

Better Auth runs in the Next.js app and signs short-lived JWTs with its jwt plugin. The frontend sends one with each request as `Authorization: Bearer <jwt>`. The backend checks it against Better Auth's public keys (JWKS); it never reads the auth tables and shares no secret with Next.js.

The token contract, which the frontend's jwt plugin must match:

| | Value | Setting (default) |
|---|---|---|
| Algorithm | EdDSA (Ed25519); keys have a `kid` | fixed |
| Keys | JWKS at `{BETTER_AUTH_URL}/api/auth/jwks` | `AUTH_JWKS_URL` |
| Issuer (`iss`) | `BETTER_AUTH_URL` without a trailing slash | `AUTH_ISSUER` (`BETTER_AUTH_URL`, default `http://localhost:3000`) |
| Audience (`aud`) | `quire-api` | `AUTH_AUDIENCE` |
| Lifetime | 15 minutes; `exp` and `iat` are required | set in the frontend |
| Claims | `sub` (Better Auth user id), `email`, `emailVerified` (boolean), `name` | set in the frontend |

- A missing, malformed, expired or wrongly signed token gets `401` with `WWW-Authenticate: Bearer`. If the JWKS can't be fetched and no keys are cached, requests get `503`, and the next fetch waits 5 seconds.
- Keys are cached. A token signed with an unknown `kid` (a rotated key) refetches the JWKS, at most once a minute. Keys are also refetched once they are 10 minutes old, so a key Better Auth stops publishing stops working; if that refetch fails, the cached keys keep working.
- The first request from a new Better Auth user creates a row in `user`, linked by `user.auth_user_id`. A row from before Better Auth with the same email and no `auth_user_id` is linked instead, but only when `emailVerified` is exactly `true` (Google sign-in). Password accounts have unverified emails, and anyone can sign up with any address, so a missing or `false` claim never links a row.
- If an unverified token's email matches such a row, the request gets `409` ("An account with this email already exists. Sign in with Google to link it.") and nothing is created: `user.email` is unique, and the row's data stays with whoever proves they own the address. An unverified email that matches no row creates a new user as usual.
- `get_current_user_id` still returns the user's integer id, so routers don't change. `GET /me` returns the signed-in user.

## Claude API keys

Quire calls Claude with each user's own API key (bring your own key). The backend has no Claude key of its own and never reads `ANTHROPIC_API_KEY`: every client is built from the signed-in user's saved key (`app/services/claude.py`). Model ids live only in `app/claude_models.py`.

| Endpoint | What it does |
|---|---|
| `PUT /me/api-keys/anthropic` with `{"api_key": "..."}` | Checks the key with Claude (one `GET /v1/models` call, no retries, 10 second timeout), then saves it encrypted, replacing any saved key. A key Claude rejects (401 or 403) gets `422`, and so does a key whose account has a billing problem (402), with its own message; if Claude can't be reached or answers with a server error, `503` and nothing is saved. A rate-limited key (429) is saved, because Claude recognised it. |
| `GET /me/api-keys/anthropic` | `{"provider", "saved", "last_four", "updated_at"}`. Never the key. |
| `DELETE /me/api-keys/anthropic` | `204`, whether or not a key was saved. |

All three need sign-in. Keys are never returned, logged or stored in plain text, and validation errors on these routes don't repeat the request body. Don't set `ANTHROPIC_LOG=debug` in production: the SDK then logs request details.

### Encryption keys

Saved keys are encrypted with [Fernet](https://cryptography.io/en/latest/fernet/) under the keys in `API_KEY_ENCRYPTION_KEYS`, a comma-separated list with the newest first. Without it (or with a value that isn't a Fernet key), saving a key answers `503` ("Saving API keys isn't set up on this server.") and the log says which setting is wrong. Generate a key with:

```bash
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Keep it as secret as the database password, and keep a copy: if every key that encrypted a saved API key is lost, those users have to save their keys again.

To rotate:

1. Put a new key first and keep the old ones after it: `API_KEY_ENCRYPTION_KEYS=<new>,<old>`. Restart the API. New saves use the new key; old ones still read.
2. Re-encrypt every saved key with the new key (from `backend/`, with the same environment):

   ```bash
   python -m app.services.api_keys rotate
   ```

   It prints how many keys it re-encrypted, and exits with an error listing any it couldn't read with the listed keys.
3. Once it reports no unreadable keys, remove the old key from `API_KEY_ENCRYPTION_KEYS` and restart.

Fernet doesn't bind a ciphertext to its row, so someone who can write to the database could swap two users' encrypted keys. Anyone with that access can already do more harm, so this is an accepted trade-off.

## Generating with Claude

Every Claude call uses the signed-in user's saved key (`app/services/claude.py`). Which model each feature uses, its `max_tokens` and its effort are set in `app/claude_models.py`. [Compose](#compose-api) is the only caller today. RE:ZERO's chat routes (`/chats`, `/messages`, `/files`) and their tables were removed on 2026-12-22. `stream_reply` and `write_title` (with `CHAT_REPLY` on Opus and `CHAT_TITLE` on Haiku) are kept, with their tests, for the streamed doc build and Ask to reuse.

- **Errors** become fixed copy for the user, such as "Claude didn't accept your API key. Update it in settings." or "Claude is busy right now. Try again in a moment.", never the API's own message. No saved key is `409` ("Add your Claude API key in settings to use AI."); a key no encryption key can read is `409` ("Your saved key can't be read. Save it again."), both before anything is sent.
- **Refusals and fallbacks:** streamed calls opt into the API's server-side fallbacks (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`). When a safety classifier declines a request, the API re-runs it in the same call on the model Anthropic recommends for that kind of refusal, and that re-run is billed to the user's key at that model's rates. If every model declines, the user sees "Claude declined to answer this. Try rewording it." `write_title` doesn't use fallbacks.
- Logs record the error type and Claude's request id, never the key, the prompt or the API's error message.

## Docs API

A doc is an ordered list of blocks, stored as JSON in `doc.blocks` (see [SPEC §2](../docs/SPEC.md#blocks) and [§10](../docs/SPEC.md#10-decisions-and-open-questions)). Every endpoint needs sign-in. Ids in paths are public UUIDs (`workspace.public_id`, `doc.public_id`).

| Endpoint | Does |
|---|---|
| `GET /workspaces/{workspace_id}/docs` | Lists the workspace's docs, newest change first, without their blocks: `id`, `title`, `revision`, `created_at`, `updated_at` |
| `POST /workspaces/{workspace_id}/docs` | Creates a doc from `{"title", "blocks"?}`. `201` with the doc |
| `GET /docs/{doc_id}` | The doc: the fields above plus `workspace_id` and `blocks` |
| `PATCH /docs/{doc_id}` | Replaces the `title`, the whole `blocks` list, or both, and adds one to `revision`. Send the `revision` you last saw: if the doc has changed since, you get `409` ("This doc changed since you opened it. Reload to see the latest version.") and nothing changes. Leave `revision` out only to overwrite whatever is there |
| `DELETE /docs/{doc_id}` | Deletes the doc. `204` |

Blocks (`app/schemas/docs.py`) are told apart by `type`. Each has an `id` (a UUID, made for you if you leave it out) that must stay the same across edits, because anchors will point at it. Unknown types and unknown fields are refused with `422`.

| `type` | Fields |
|---|---|
| `text` | `markdown`: one flowing chunk, up to 200,000 characters; `sources`: the chunks from Stacks it came from, left out when empty (see [Block sources](#block-sources)) |
| `image` | `src`: an `https` URL of up to 2,048 characters; `alt` (default `""`) |
| `widget` | `widget`: a slug such as `bar-chart` (lowercase letters, digits and hyphens, starting with a letter); `props`: a JSON object (default `{}`) |

A doc holds up to 1,000 blocks with unique ids, and a title of 1 to 200 characters (trimmed). Text anywhere in a doc can't contain the NUL character (U+0000), because Postgres can't store it (`422`). Numbers in `props` must be finite.

Only a workspace's owner can see or change it and its docs, checked in one place (`app/services/workspace_access.py`) because roles and sharing are still open (SPEC §10). A workspace or doc that isn't yours answers `404`, the same as one that doesn't exist, so ids can't be probed. The older workspace routes (`GET`, `PATCH` and `DELETE /workspaces/{id}`) still answer `403` instead. Deleting a workspace deletes its docs.

### Building a doc (stream)

`POST /workspaces/{workspace_id}/docs/build/stream` has Claude write a new doc in the workspace from a brief and the sources you pick ([SPEC §6](../docs/SPEC.md#6-creating-a-doc)), section by section (`app/services/doc_build.py`, `doc_build_events.py`).

- **Request:** `{"brief", "title"?, "source_ids"?}`. The brief has Compose's prompt limits (1 to 4,000 characters after trimming, no NUL). `title` is 1 to 200 characters (trimmed); without it, the doc takes its first `#` heading, cut to 200 characters, or "Untitled doc". `source_ids` are at most 20, each once, all in this workspace and 400,000 characters together, as for [Compose](#compose-api). Only the picked sources are sent, whole, as their chunks: the build doesn't [search](#stacks-search) ([SPEC §10](../docs/SPEC.md#10-decisions-and-open-questions)).
- **Errors before the stream** are plain JSON, and nothing is sent to Claude: `404` for a workspace that isn't yours ("Workspace not found") or a source outside it ("Source not found"), `422` for an invalid body or sources that are too long, `409` for no saved key or an unreadable one.
- **The call** (`write_doc` in `app/services/claude.py`): `DOC_BUILD` from `app/claude_models.py` (Opus, effort `medium`, up to 64,000 tokens, a 120-second step timeout), plain markdown with server-side fallbacks. The instructions and then the sources (cached) go in the system prompt, and the brief and title as JSON in the user turn. Claude writes `# Title`, an optional intro, then sections that each start with `## Heading`.
- **Sections:** each `##` section becomes one text block, its heading line included; the intro before the first `##` is block 0. `###` and deeper stay inside their section, and a `##` inside a ``` or ~~~ fence doesn't split. Empty sections are dropped, line breaks become LF and NUL is removed (`app/services/doc_build_sections.py`).
- **Events** (`200`, `text/event-stream`, `cache-control: no-store`, `x-accel-buffering: no`):

  | Event | `data` | When |
  |---|---|---|
  | `progress` | `{"step":"reading"}` | first |
  | `progress` | `{"step":"thinking"}`, then `{"step":"writing"}` | Claude started thinking, then writing |
  | `title` | `{"title"}` | the title you gave (at once), or the doc's `#` heading once written |
  | `section_start` | `{"index","heading"}` | a `##` heading arrived; `heading` is its plain text, cut to 200 |
  | `section` | `{"index","heading","markdown"}` | that section is written (the intro has `heading` `""` and no `section_start`) |
  | comment `: keep-alive` | none | every 10 seconds with nothing else to send |
  | `done` | the stored doc, as `GET /docs/{id}` returns it | the last event |
  | `error` | `{"detail": "<fixed copy>"}` | nothing was stored; the last event |

- **Preview vs stored doc:** streamed sections are a preview. `done` is the stored doc: the final text, split again, which is what the preview showed unless something went wrong. The doc is created only when the build finishes, in one write, and also if the client leaves mid-build (the call runs on the user's key either way). Nothing partial is ever stored.
- **Error copy:** Claude's failures use the same copy as [Generating with Claude](#generating-with-claude). Running out of tokens is "The doc got too long to write in one go. Ask for a shorter doc, or build it in parts."; a doc with no sections, more than 1,000, or a section over 200,000 characters is "Compose couldn't write this doc. Try again."; a workspace deleted mid-build is "This workspace was deleted, so the doc wasn't saved."; anything unexpected is "Couldn't build this doc. Try again."
- **Sources:** each section's block records the chunks it draws on (see [Block sources](#block-sources)). The brief isn't kept in the doc's history yet.
- **Logs** record the stop reason, the error type, Claude's request id and section counts, never the key, the brief, the title, the sources or the doc.
- **Load:** as with Compose's stream, each open build holds a server worker thread for its whole run. Moving the stream generators to async is a follow-up, due before many people use the app at once.

### Block sources

A text block may carry `sources`: the chunks from Stacks that its text came from ([SPEC §10](../docs/SPEC.md#10-decisions-and-open-questions)), stored in the block JSON, so no migration is involved.

- **Shape:** a list of `{"chunk_id", "source_id", "content_hash"}`: the chunk's and its source's public ids, and the chunk's sha256 (64 lowercase hex characters) when the text was written. At most 32, each chunk once; anything else is `422`. An empty list is left out, so a block without sources reads and stores exactly as before.
- **Who fills it:** Compose and the doc build. Claude sees each picked source's chunks with short refs (`c1`, `c2`, ... in source-id, then position order) and names the refs a change or section draws on. The server maps them back to chunks; a ref Claude wasn't given is dropped (only a count is logged), repeats are removed and the list is cut at 32.
- **The doc build** asks Claude to end each section with a line such as `[sources: c1, c4]` (or `[sources:]`). Lines that are exactly that, outside ``` and ~~~ fences, are taken out of the markdown, in the streamed preview and the stored doc, and their refs become the block's sources. A section that was only such a line is dropped, and the preview numbers sections as the stored blocks.
- **Manual edits keep a block's sources:** the editor sends blocks back as they came, changing only `markdown`, and `PATCH` stores `sources` as sent.
- **Staleness** is checked by the client (Lens): a block's source is current if its source still has a chunk with that `content_hash`, and possibly stale if not (the source changed or was removed). `GET /stacks/{id}` lists each chunk's `id` and `content_hash` for this.

## Compose API

Compose is the AI that writes ([SPEC §3](../docs/SPEC.md#compose-right-sidebar-the-ai-that-writes)). It never edits a doc: it proposes changes, which are stored as `ProposedChange`s in a `ComposeSession` for the user to accept or reject. Every endpoint needs sign-in, and the same owner-only rule as docs applies (`404` for anything that isn't yours).

| Endpoint | Does |
|---|---|
| `POST /docs/{doc_id}/compose` | Sends `{"prompt", "source_ids"?, "session_id"?}` to Claude with the open doc and stores what it proposes. `201` with `{"session", "message", "changes"}`: `message` is Claude's short note about what it proposed (model text, so show it as text), and `changes` are the new proposed changes |
| `POST /docs/{doc_id}/compose/stream` | The same request and checks, answered as server-sent events: progress while Claude works, then the same body as a `done` event. The app uses this one (see **Streaming** below) |
| `GET /compose/sessions/{session_id}` | `{"session", "changes"}`: the session's changes in order, whatever their status |
| `POST /compose/changes/{change_id}/accept` | Sends `{"revision"}`, the doc revision the client last saw (required). Applies the change to the doc and records it in the doc's history. `200` with `{"doc", "change"}`: the doc at its new revision and the change, now `accepted` |
| `POST /compose/changes/{change_id}/reject` | Marks the change `rejected`. `200` with the change. The doc and its history aren't touched |
| `GET /docs/{doc_id}/history` | The doc's history, newest first: `[{"id", "revision", "kind", "prompt", "summary", "created_at"}]` |

- **Prompt:** 1 to 4,000 characters after trimming, no NUL. Each prompt stands alone with the current doc ("the doc is the memory"); `session_id` only groups its changes with an earlier session's, and their `position` carries on from there. A session of another doc is `404` ("Compose session not found").
- **Sources:** Compose reads the sources named in `source_ids` (none is fine), and they must be in the doc's own workspace, or it's `404` ("Source not found"). They're sent whole, as their [Stacks chunks](#stacks), each with a short ref (`c1`, `c2`, …, numbered across sources in id order). Compose also [searches Stacks](#stacks-search) for the prompt and sends what it finds, with refs after the picked ones. At most 20 sources, each once, and 400,000 characters together; more is `422` ("These sources are too long to use together. Pick fewer sources."). Each change records the id and `content_hash` of every source it was given, picked or found, for staleness later.
- **Doc size:** the doc as Compose sends it (its title and blocks as JSON) may be at most 400,000 characters; a longer one is `422` ("This doc is too long for Compose. Move some sections into another doc, then try again."), on both routes and before the key is read. With the sources' cap, a request stays well inside the model's context window.
- **Change kinds** (`app/schemas/compose.py`), told apart by `kind`; each also has a `summary` of 1 to 200 characters:

| `kind` | `change` holds | Means |
|---|---|---|
| `edit_text` | `anchor`: a [`TextAnchor`](#anchors) on the range to replace; `markdown`: its replacement (empty removes it) | Replace that range of a text block |
| `insert_block` | `after_block_id` (`null` is the top of the doc); `block`: a new text block with an id made by the server | Add a text block |
| `delete_block` | `block_id` | Remove a block |

- **Other fields:** a change also has `id`, `session_id`, `doc_id`, `position`, `prompt`, `status` (`proposed`, `accepted` or `rejected`), `base_revision` (the doc's revision when Compose read it), `created_at` and `decided_at`.
- **Checking what Claude proposes:** Claude replies with structured output (`app/services/compose_prompt.py`, `OUTPUT_SCHEMA`), quoting the text an edit replaces rather than giving offsets. The server keeps at most 10 changes and drops any that names a block the doc doesn't have, edits a block that isn't text, quotes text that isn't in its block exactly once, inserts after an unknown block, or fails validation. If Claude proposed changes and none fit, it's `502` ("Compose couldn't propose a change this time. Try again.") and nothing is stored. Proposing no changes is a normal `201`.
- **Errors:** no saved key is `409` ("Add your Claude API key in settings to use AI."), an unreadable one `409` ("Your saved key can't be read. Save it again."), both before anything is sent. Claude's failures are `502` with the same fixed copy as [Generating with Claude](#generating-with-claude) (key rejected, billing, rate limit, busy, unreachable, declined), and nothing is stored. A reply cut off at `max_tokens`, one whose schema couldn't be enforced, or one that isn't a JSON object is `502` with the "couldn't propose" copy.
- **The call** (`app/services/claude.py`, `compose_changes`): one streamed request with `COMPOSE` from `app/claude_models.py` (Opus, effort `medium`, up to 64,000 tokens) and its own 120-second timeout (`COMPOSE_TIMEOUT`, for connecting and for each gap between streamed events, so a call that keeps streaming can take longer in total), with server-side fallbacks (see [Generating with Claude](#generating-with-claude)). Each change records the model that answered: a fallback model if one ran, otherwise `COMPOSE`'s. No database transaction is open while it runs. If a server-side fallback takes over mid-output, the reply keeps the declined model's partial text, then a `fallback` block, then the fallback model's text: the text blocks are read together as one JSON object first and, if that fails, only the text after the last `fallback` block is. A call can run for minutes, so the app uses the stream route, and the Next.js proxy gives that one path 15 minutes instead of its usual 30 seconds.
- **Streaming** (`app/services/compose_events.py`): `POST /docs/{doc_id}/compose/stream` runs the same checks first, and any that fails is an ordinary JSON error (`404`, `409` or `422` with `detail`), before anything is streamed or sent to Claude. Then it answers `200` with `text/event-stream` (`cache-control: no-store`, `x-accel-buffering: no`):

  | Event | `data` | When |
  |---|---|---|
  | `progress` | `{"step":"reading"}` | first, as soon as the stream opens |
  | `progress` | `{"step":"thinking"}` | Claude started thinking |
  | `progress` | `{"step":"writing","changes":N}` | Claude is writing; N is how many changes it has started so far (0 first), for display only |
  | comment `: keep-alive` | none | every 10 seconds with nothing else to send |
  | `done` | the JSON route's `201` body, `{"session", "message", "changes"}` | stored; the last event |
  | `error` | `{"detail": "<fixed copy>"}` | nothing was stored; the last event |

  The stream always ends with exactly one `done` or `error`. Its `detail` is the same copy as the JSON route's `502`s, or "This doc was deleted, so Compose's changes weren't saved.", or "Compose couldn't finish. Try again." for anything unexpected. Every line of an event's data gets its own `data:` field, so model text can't end an event or forge one. The Claude call and the write run in a worker thread with their own database session, and the route returns its own connection before streaming. So a client that leaves mid-run doesn't cancel anything: the call finishes on the user's key and its changes are stored as usual.
- **Prompt caching:** the request is laid out fixed instructions, then the picked sources (system), then the doc, what search found (if anything) and then the prompt (user). Breakpoints sit on the sources and on the doc, so a second prompt about the same doc and sources reads both from the cache. The doc and sources are sent as JSON strings, sorted by id, so the same picks give the same bytes and their text can't break out of a wrapper and pose as instructions.
- **Logs** record the stop reason, the error type, Claude's request id and how many changes were dropped. Never the key, the prompt, the doc, the sources, the changes or the API's error message.
- **Accepting** applies the change to the doc as it is now, which may be later than `base_revision`:
  - `revision` must be the doc's current one, or it's `409` ("This doc changed since you opened it. Reload to see the latest version."), as with `PATCH /docs/{id}`. Accepting several changes in a row means sending each response's `doc.revision` with the next.
  - `edit_text` finds its quote again the way [anchors](#anchors) are re-found, so an edit elsewhere in the block doesn't stop it, and splices in the replacement. `insert_block` goes after `after_block_id` (`null` is the top); if its block's id is already in the doc, it gets a new one. `delete_block` removes its block.
  - If the block is gone or no longer text, the quote can't be found, `after_block_id` is gone, or the result isn't a valid doc (too many blocks, or markdown over 200,000 characters), it's `409` ("This change no longer fits the doc. Reject it, or ask Compose again.") and the change stays `proposed`.
  - The doc's new blocks and revision, the history entry and the change's new status are committed together, or none of them is. Two accepts at once can't both apply: one gets `409`.
- **Deciding once:** a change that's already `accepted` or `rejected` can't be accepted or rejected again (`409`, "This change was already accepted or rejected."). An unknown change, or someone else's, is `404` ("Change not found").
- **History** (`doc_version`) keeps, for each accepted change, the doc's revision after it, the prompt, the summary and the change as it was applied (an edit's anchor where its quote was found, an inserted block with the id it got, and a deleted block's content, which nothing else keeps). Only accepted Compose changes are recorded for now: manual edits through `PATCH` aren't, and there's no restore yet. The applied change isn't served yet; restore will need it.

Deleting a doc deletes its sessions, changes and history.

**Sources on changes:** Compose's schema asks every `edit_text` and `insert_block` for `sources`, the refs of the chunks its text draws on (a change without the key is dropped). An insert's new `block` carries them as [block sources](#block-sources); an edit carries them as its own `sources` (left out when empty). Accepting an edit sets the block's sources to the ones it already had, then the edit's, each chunk once, cut at 32; history keeps the applied change with its sources. A delete has none.

## Ask API

Ask is the AI that explains ([SPEC §3](../docs/SPEC.md#ask-margin-threads-the-ai-that-explains)): a question about the open doc, or about a passage of it, answered in a margin thread with citations to the sources the user picked. It's read-only, and threads are temporary: **nothing is stored**, so the client sends the thread's earlier turns back with each question. It needs sign-in, and the owner-only rule applies (`404` for anything that isn't yours).

| Endpoint | Does |
|---|---|
| `POST /docs/{doc_id}/ask/stream` | Sends `{"question", "quote"?, "source_ids"?, "history"?}` to Claude with the open doc and streams the answer as server-sent events (below) |

- **Question:** 1 to 4,000 characters after trimming, no NUL.
- **Quote** (optional): `{"block_id", "text"}`, the text the reader selected, as shown (not the block's markdown, so it isn't an [anchor](#anchors)), 1 to 5,000 characters and not only spaces. Its block must still be in the doc (`409`, "The text you selected isn't in this doc any more. Reload the doc, then select it again.") and be a text block (`422`, "Ask works on text. Select text in a paragraph, then try again."). It belongs to the thread's first question: with `history`, that's `history[0]`. Without a quote, Ask answers about the whole doc.
- **History:** at most 10 earlier turns, `[{"question", "answer"}]`, oldest first; each answer 1 to 20,000 characters and not only spaces (Claude rejects a blank text block). Answers go back to Claude as plain text, without their citations.
- **Sources:** as for Compose: only the sources in `source_ids` (none is fine), in the doc's workspace (`404`, "Source not found"), at most 20, each once, 400,000 characters together (`422`). Ask also [searches Stacks](#stacks-search) for the question. The doc has Compose's size cap (`422`). No key or an unreadable one is `409`. All of these are plain JSON errors, before anything is streamed or sent to Claude.
- **Events** (`app/services/ask_events.py`), `200` with `text/event-stream` (`cache-control: no-store`, `x-accel-buffering: no`):

  | Event | `data` | When |
  |---|---|---|
  | `progress` | `{"step":"reading"}` | first |
  | `progress` | `{"step":"thinking"}` / `{"step":"writing"}` | Claude's phase changes |
  | `text` | `{"text":"<delta>"}` | answer text as it arrives, for display only |
  | comment `: keep-alive` | none | every 10 seconds with nothing else to send |
  | `done` | `{"segments":[{"text","citations":[0]}],"citations":[{"source_id","source_title","chunk_ids":[…],"start","end","excerpt"}],"model"}` | the last event |
  | `error` | `{"detail":"<fixed copy>"}` | the last event; throw away the streamed text |

  Exactly one `done` or `error` ends the stream. `detail` is the fixed copy of [Generating with Claude](#generating-with-claude), "Ask couldn't finish this answer. Try asking a shorter question." for an answer cut off at `max_tokens`, or "Ask couldn't finish. Try again." for anything unexpected. An answer with no text is an `error` too ("Claude couldn't answer this request. Try again."), since the thread couldn't send it back. Model text can't end or forge an event (each `text` delta is JSON).
- **Answers and citations:** each picked source goes to Claude as a custom-content document with one text block per [Stacks chunk](#stacks), with citations on, and each chunk [search](#stacks-search) found is a document of its own. An answer is plain prose split into `segments`; each lists the indexes of the `citations` that back it. A citation names whole chunks (`chunk_ids`, in order) and their span in the source's text (`start`/`end`, code points, at the time of citing). `excerpt` is cut from our own copy of the source (at most 600 code points, then "…"), never the model's quoted text. A citation naming a document or block that wasn't sent is dropped (only the count is logged), and repeats are merged. A chunk id the source no longer has means that passage changed after it was cited.
- **The call** (`app/services/claude.py`, `answer_question`): one streamed request with `ASK` from `app/claude_models.py` (Opus, effort `medium`, up to 16,000 tokens), its own 120-second step timeout (`ASK_TIMEOUT`) and server-side fallbacks. Citations can't be combined with structured outputs, so the answer is free text, and citations are read from the final message. After a mid-output fallback, every text block is kept in order and `model` names the fallback model. Prompt caching: breakpoints on the last document, the doc and the last earlier answer, so follow-up questions read the sources and the doc from the cache.
- **Leaving stops the call:** nothing is stored, so when the reader closes the stream, the route closes its event generator (Starlette alone would leave it for the garbage collector), and the worker closes Claude's stream at its next event. The route returns its database connection before streaming, and the worker never uses one.
- **Load:** each open stream holds a server worker thread, as Compose's does. Moving the stream generators to async is a follow-up, needed before many people use the app at once.
- **Logs** record the stop reason, the error type, Claude's request id and how many citations were dropped. Never the key, the question, the quote, the doc, the sources or the answer.

### Promote

`POST /docs/{doc_id}/ask/promote` (`201`) is Ask's one write, and it doesn't change the doc ([SPEC §3](../docs/SPEC.md#ask-margin-threads-the-ai-that-explains)): it turns a finished answer into one Compose [proposed change](#compose-api), which is reviewed, accepted or rejected like any other. It makes no Claude call, so it needs no key.

- **Request:** `{"question", "answer", "citations", "after_block_id", "model"}`. `question` is the thread's question (as for Ask). `answer` is the answer's segments joined, as the client sends it back in `history`: 1 to 20,000 characters, not only spaces, no NUL. `citations` is `[{"source_id", "chunk_ids"}]` from the answer, at most 50, each with 1 to 20 chunk ids. `after_block_id` is the block the thread was about, or `null` (or left out) for a thread about the whole doc. `model` is the answer's `model`, matching `^claude-[a-z0-9-]{1,57}$`. Anything else is `422`.
- **The block:** one text block inserted after `after_block_id`, or at the top for `null`. Its markdown is a quote: the question in bold on one line (line breaks become spaces), an empty quote line, then each line of the answer, ending in a hard break (two spaces) so the answer's line breaks stay. Spaces around each answer line are dropped, so indenting can't make a code block. Markdown punctuation (`` \ ` * _ [ ] < > # ! | & ~ ``) is backslash-escaped, and so are `-`, `+` and `=` at the start of a line and the `.` or `)` of a `1.` or `1)` that starts one. So the question and answer read as the plain text Ask showed: no HTML, markdown link, image, heading, list, rule, table, code or strikethrough gets in. **Known limit:** GFM still links a bare URL or email address (`https://…`, `www.…`, `name@example.com`), showing the address itself; backslash escapes don't stop that.
- **Sources:** each cited chunk is looked up by id, and kept only if it belongs to the named source **and** that source is in the doc's own workspace. Anything else is dropped without a word (only the count is logged), so a client can't make a block point into another workspace. The kept chunks become the block's [sources](#block-sources) (chunk id, source id and the chunk's hash), each once and at most 32, in citation order. The change's own `sources` lists the cited sources' ids and hashes, as Compose's do.
- **Stored:** a new Compose session with that one change, `kind` `insert_block`, summary "Promoted from Ask", the question as its prompt, the answer's `model`, and the doc's current revision as `base_revision`. The response is Compose's (`{"session", "message", "changes"}`) with the message "Promoted from Ask. Accept or reject it in the doc."
- **Errors:** someone else's doc or a missing one is `404` ("Doc not found"). An `after_block_id` that isn't a block of the doc is `409`: "The text this answer was about isn't in this doc any more. Reload the doc, then ask again." Nothing is stored for either.
- **Accepting** goes through `POST /compose/changes/{id}/accept`. History records it as a Compose change with the question as its prompt.
- **Logs** record only how many cited chunks were dropped, never the question or the answer.

## Anchors

Threads, citations and diffs will point at a range of text inside one text block (SPEC [§2](../docs/SPEC.md#blocks), [§10](../docs/SPEC.md#10-decisions-and-open-questions)). Nothing stores or serves anchors yet: `app/schemas/anchors.py` defines the shape and `app/services/anchors.py` makes them and finds them again. There's no table or endpoint.

A `TextAnchor` is:

| Field | Holds |
|---|---|
| `block_id` | The text block's id, which never changes while the block exists |
| `start`, `end` | Where the quote starts and ends in the block's markdown source, counted in Unicode code points (Python `str` indexes, not UTF-16 units or bytes). `end - start` is the quote's length |
| `quote` | The anchored text: 1 to 5,000 characters, not only whitespace |
| `prefix`, `suffix` | Up to 32 characters before and after the quote, to tell repeats apart (shorter at the block's edges) |

`anchor_at(block_id, markdown, start, end)` makes one, and raises `AnchorRangeError` for an empty, whitespace-only, too long or out-of-range selection. After the block changes, `reanchor(anchor, markdown)` finds it again:

1. If the quote is still at `start`–`end`, it stays there.
2. Otherwise every exact occurrence of the quote is a candidate, overlapping ones included.
3. The candidate whose surrounding text matches the stored prefix (read backwards) and suffix (read forwards) for the most characters wins; on a tie, the one nearest the old `start`, then the earliest.
4. The result has the new offsets and fresh `prefix` and `suffix`.

There's no fuzzy matching: if the quote itself was edited or deleted, `reanchor` returns `None` and whatever owns the anchor (a thread, later) is orphaned (SPEC [§3](../docs/SPEC.md#ask-margin-threads-the-ai-that-explains)). `reanchor_in_blocks(anchor, blocks)` also returns `None` when the block is gone or isn't a text block. The cases in `tests/fixtures/anchors/cases.json` pin how anchors are made (`anchor_at`) and found again (`reanchor`); a TypeScript port in the browser must pass them too, converting its UTF-16 offsets to code points and cutting context at 32 code points, never between the two UTF-16 halves of one code point. "Only whitespace" means what Python's `str.isspace()` accepts, which differs from JavaScript's `trim()` for a few rare characters.

Re-finding takes time linear in the block's length plus the number of places the quote occurs, even when the quote overlaps itself throughout a full-size block (the worst case takes about a tenth of a second).

## Stacks

Stacks is where a workspace's sources live ([SPEC §2](../docs/SPEC.md#stacks)). A source can be pasted text or markdown (`kind: "text"`) or extracted PDF text (`kind: "pdf"`); both use the same chunker, and both are embedded in the background when they're added (see [Stacks index](#stacks-index)). There's no search yet. Every endpoint needs sign-in, ids in paths are public UUIDs, and access is checked in `app/services/workspace_access.py` like docs: a workspace or source that isn't yours answers `404` ("Workspace not found", "Source not found").

| Endpoint | Does |
|---|---|
| `GET /workspaces/{workspace_id}/stacks` | Lists the workspace's sources, newest change first, without their text: `id`, `kind`, `title`, `content_hash`, `chunk_count`, `created_at`, `updated_at` |
| `POST /workspaces/{workspace_id}/stacks` | Adds a source from `{"kind": "text", "title", "text"}`. `201` with the source |
| `GET /stacks/{source_id}` | The source: the fields above plus `workspace_id`, `text` and `chunks` (`id`, `position`, `start`, `end`, `content_hash`; a chunk's text is `text[start:end]`) |
| `PATCH /stacks/{source_id}` | Replaces the `title`, the `text`, or both. Changed text is chunked again |
| `DELETE /stacks/{source_id}` | Deletes the source and its chunks. `204` |

A title is 1 to 200 characters (trimmed). The text is normalized before anything else: `\r\n` and `\r` become `\n`, it's put in Unicode NFC, and trailing whitespace at the very end is dropped. It must then hold 1 to 500,000 characters (code points), not only whitespace, and no NUL (`422` otherwise). `content_hash` is the sha256 (hex) of the normalized text. Deleting a workspace deletes its sources.

Chunks (`app/services/stacks_chunks.py`) are what built content will cite, and their hashes are how it will tell it's possibly stale ([SPEC §10](../docs/SPEC.md#10-decisions-and-open-questions)), so boundaries only move near an edit:

1. Lines group into paragraphs at blank lines, except inside ```` ``` ```` or `~~~` fences, which stay one paragraph.
2. A markdown heading (`#` to `######` and a space, outside fences) starts a new section; chunks never cross sections.
3. Within a section, paragraphs are packed into chunks of at most 2,000 characters, with no overlap. A longer paragraph is cut at the last whitespace before the limit, or at the limit.
4. A chunk leaves out whitespace at its edges, so blank lines between chunks don't change hashes. Its `content_hash` is the sha256 of its text in UTF-8. Offsets are code points into the normalized text.

When the text changes, a chunk whose hash is unchanged keeps its row and `id` and only moves; the rest are replaced. Changing these rules changes hashes and would flag every doc built from an existing source as stale, so `tests/fixtures/stacks/chunking.json` pins them.

### Stage a PDF for Stacks

Sign in and POST `{"content_type":"application/pdf"}` to
`/workspaces/{workspace_id}/stacks/uploads`. The response contains an opaque
`upload_id`, S3 `url`, form `fields`, `expires_in_seconds` (300), and
`max_bytes` (20 MiB). Submit all fields unchanged to that URL as a multipart
POST, with the file as the **last** field named `file`. Do not send a Quire
bearer token to S3. A successful S3 response (normally 204) means **staged**,
not imported. Nothing is added to the source list and no embedding job runs.

The server signs a Signature V4 POST with a fresh key under `stacks-staging/{workspace_id}/`. S3's
signed policy restricts the key, declared type, and object size (1 byte through
20 MiB). The declared type does not verify the contents. The form is a temporary
bearer capability: do not log it or persist it; it can be reused to overwrite
that same key until it expires. The completion endpoint below reads one snapshot; later object overwrites do not change the saved source.

Use the existing S3 bucket and region configuration. The signing identity
needs `s3:PutObject` for staging and `s3:GetObject` for completion on the bucket's `stacks-staging/*` objects. For a browser
client allow POST in the bucket's CORS configuration for the exact trusted
frontend origin(s). Keep the bucket private. Configure a lifecycle expiration
for this staging prefix (e.g. one day; also expire noncurrent versions in a
versioned bucket). Ticket expiry does **not** remove objects. This PR does not
change bucket configuration; enable cleanup before using staging with real data.

### Complete a PDF import

After the S3 POST succeeds, POST `{"title":"Field notes"}` to
`/workspaces/{workspace_id}/stacks/uploads/{upload_id}/complete` with the
owner's Quire session token. The API reconstructs the staging key from both IDs;
it never accepts a bucket, URL or storage key from the caller. A single GET
supplies the exact bytes used for extraction. Success returns the ordinary
source with `kind: "pdf"`, normalized text, chunk offsets and hashes (201).
Retrying the same upload while the source exists returns its current contents
(200) without re-reading S3. A new import is indexed in the background like
pasted text, so the 201 says `index_status: "pending"`; a retry that returns the
existing source starts no second task (use `POST /stacks/{source_id}/index` to
index it again). Concurrent completions publish only once. If the
owner explicitly deletes the source, a new completion can import it again while
the object still exists. Staging cleanup remains the bucket lifecycle's job.

Only PDF text layers are imported; no OCR, page-coordinate citations or
retained original PDF are created. The parser runs on Linux in a
separate process, with at most two active imports per API worker, a 20 MiB
download ceiling, 200 pages, 500,000 extracted code points, 768 MiB address
space, 8 CPU seconds and a 15-second wall timeout. Empty, encrypted, invalid
or excessive documents return 422 without a source. Missing objects return
404 when S3 reports NoSuchKey; S3 can return AccessDenied instead for a missing
key without ListBucket permission. Storage or worker unavailability returns
503. Do not grant broad bucket-listing access just to distinguish these cases.

## Stacks search

Compose and Ask search the doc's own workspace in Stacks as well as reading the sources the user picked ([SPEC §10](../docs/SPEC.md#10-decisions-and-open-questions), AI search scope). The doc build doesn't search. The code is `app/services/stacks_search.py`.

- **What's searched:** chunks of the doc's workspace that have a vector from the current embedding model (`embedding_model` equals `MODEL` in `app/services/stacks_embeddings.py`), outside the picked sources. Never another workspace. Ranked by cosine distance, then chunk id; at most 8 (`SEARCH_LIMIT`). The chunk-id tie-break keeps Postgres off the HNSW index (an index that orders by distance can't be followed by a second sort key), so the ranking is exact over the workspace's chunks.
- **The query:** Compose's prompt; for Ask, the selected text, a blank line and the question (the question alone without a selection). Trimmed and cut to the first 2,000 code points, Voyage's limit here. It's embedded as `input_type: "query"`.
- **When search can't run** it finds nothing and the request goes on with the picked sources only, with no message: no `VOYAGE_API_KEY`, a Voyage error or timeout (`SEARCH_TIMEOUT`, 10 seconds for each read, write or pool wait and 5 to connect, all before Compose or Ask starts), a query Voyage can't take, or nothing indexed. When nothing in the workspace is searchable, Voyage isn't called at all.
- **Cost:** one Voyage query per Compose prompt or Ask question, on the server's own key, not the user's.
- **Where found passages go:** after every prompt cache breakpoint, so search never changes the cached prefix. Compose gets them as JSON, `{"found":[{"source_id","title","ref","text"}]}`, between the doc and the prompt, with refs continuing after the picked chunks'. Ask gets one cited custom-content document per found chunk in the current question's message, before the question; citations count them after the picked documents.
- **Transactions and logs:** no transaction stays open during the Voyage call. Logs hold the number of chunks found and failure class names, never the query or Voyage's answer.
- **Known limit:** because the scan is exact, each search computes the distance to every searchable chunk in the workspace. That's fine at today's sizes. For large workspaces, ordering by distance alone would use the HNSW index, but its workspace filter runs after the index scan (`ef_search` 40), so a search could return fewer than 8 chunks; iterative index scans (pgvector 0.8 and later) fix that.

## Migrations

To create a new migration after changing a model:

```powershell
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

On macOS or Linux, use the same commands after activating `.venv`:

```bash
source .venv/bin/activate
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

There must be one migration head. If main gained a migration after your branch added one from the same parent, merge main, then set `down_revision` (and `Revises:` in the docstring) in your branch's migration to main's newest revision, and check that `alembic heads` prints one line. `tests/test_migrations.py::test_one_migration_head` fails until you do, naming both files, and CI runs it before the migrations. If your migration creates a table, add it to `CHECKED_TABLES` in that file so `test_models_match_migrations` compares its model with the migrated database.

Alembic also owns the schema of Better Auth's tables (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `auth_jwks`), including the columns the username plugin adds to `auth_user` (`username`, `displayUsername`). Better Auth reads and writes them from Next.js, but never run its `migrate` command against this database. Autogenerate skips `auth_*` tables because they have no SQLModel models (see `app/db/migration_filters.py`). When Better Auth is upgraded, regenerate `tests/fixtures/better_auth_schema.json` as described in [tests/fixtures/README.md](tests/fixtures/README.md) and add a migration for any difference.

## Tests and lint

From the `backend` directory, with the virtual environment active, install the development dependencies (they include `requirements.txt`):

```bash
python -m pip install -r requirements-dev.txt
```

Then, still from the `backend` directory:

```bash
pytest                 # run the test suite
ruff check .           # lint
ruff format --check .  # check formatting; run `ruff format .` to fix it
```

Unit tests need no `.env`, network or database. Integration tests (marked `integration`) run only when `DATABASE_URL` is set, and expect a Postgres database with the `pgvector` extension that has been migrated with `alembic upgrade head`. They are skipped otherwise. CI runs them against a `pgvector/pgvector:pg16` service.

```bash
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/quire_test alembic upgrade head
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/quire_test pytest
```

The integration tests add and remove their own rows, but use a separate database from your development one.

### Stacks embedding boundary (not yet connected)

The server-side `app.services.stacks_embeddings.embed(texts, input_type="document")`
embeds one batch of up to 32 Stacks chunks. Use `input_type="query"` for retrieval
text. Each input must be nonblank and no longer than 2,000 Unicode code points;
this local bound matches the chunk size used by Stacks. A batch is all-or-nothing, and
results follow input order. Overlength inputs are never silently truncated.
Only a caller of this function needs a server-side `VOYAGE_API_KEY`. Calling
it sends the supplied texts to Voyage; startup and existing routes do not call it.
Failures raise `EmbeddingError` without provider response bodies. No automatic retries.

The [Voyage text embeddings API](https://docs.voyageai.com/docs/embeddings)
uses `voyage-4-lite` here, which supports document and query modes and 1,024
float dimensions. The model and dimension are set in `app/claude_models.py`
with the other model ids. A future Stacks index must persist the model and dimension
alongside the vectors and use the same space for retrieval. Do not write these
vectors into another model's index or search one with them (the older Gemini
index was removed on 2026-12-22). This adapter does not create an index,
backfill data, or change search.

### Stacks index

Stacks sources are embedded with the boundary above so Compose and Ask can [search](#stacks-search) them (there is no search endpoint of its own). `app/services/stacks_index.py` does the work as a FastAPI background task after a source is added (pasted, or imported as a PDF) or its text changes, and after `POST /stacks/{source_id}/index`. Without `VOYAGE_API_KEY` sources are still saved, and their status says indexing isn't set up.

Each source has an `index_status`, with `index_error` and `indexed_at`, in list and read responses:

| `index_status` | Means |
|---|---|
| `pending` | Waiting for or running its indexing task |
| `indexed` | Every chunk has a vector from the current model; `indexed_at` is when it finished |
| `failed` | Some chunks have no vector. `index_error` is fixed copy to show as is: "Indexing isn't set up on this server yet, so this source can't be searched. It's saved; choose Index again later." without a key, otherwise "Couldn't index this source. Choose Index again in a few minutes." |

The task embeds only chunks without a vector or whose `embedding_model` isn't the current model, 32 per Voyage request, and saves each batch as it goes, so a failure keeps earlier batches and a retry sends only what's left. Chunks that keep their hash when the text changes keep their vectors. If the text changes while a task runs, the newer task sets the status, and a failure only replaces `pending`, so when Index again runs twice a slower task's failure can't hide the other's success. A title-only PATCH starts no task. An unexpected error (not just a Voyage one) also ends in `failed`, so a source isn't left `pending`. Vectors live in `stacks_chunk.embedding` (1,024 floats, HNSW cosine index) with the model that made them in `embedding_model`. Logs carry the source id and the error class only: never the key, chunk text or Voyage's response.

`POST /stacks/{source_id}/index` (owner only, `404` otherwise) sets the status to `pending`, answers `202` with the source, and starts the task. Use it to retry a failed source, or one left `pending` because the API restarted mid-task (tasks run in the API process; there is no queue yet). Sources that existed before indexing start as `failed` with "Added before indexing existed. Choose Index again to index it."
