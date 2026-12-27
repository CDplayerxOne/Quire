# AGENTS.md

Guidance for any AI agent (or person) working in this repository. Read it fully before changing anything.

## What this project is

**Quire** is an AI-native platform for interactive documents: you put your sources in **Stacks**, build read-first docs from them block by block, and question them in the margin. It's being rebuilt from an earlier app, **RE:ZERO** (a workspace-based chat and RAG tool). Most code in the repo today is still RE:ZERO.

Read these before you start:

| Document | What it's for |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Product decisions: concepts, the two AIs (Compose and Ask), widgets, collaboration, open questions. **This is the source of truth for behaviour.** |
| [docs/DESIGN.md](docs/DESIGN.md) | Design system: tokens, typography, components, the doc dial, logo, accessibility. **This is the source of truth for UI.** |
| [docs/mockups/](docs/mockups/README.md) | Reference screens exported from the design canvas. Examples, not code. |
| [frontend/AGENTS.md](frontend/AGENTS.md) | Frontend specifics. This is **Next.js 16**: read `node_modules/next/dist/docs/` before writing frontend code. Also covers Tailwind v4, applying the design system, and the frontend test setup. |

If a request conflicts with SPEC.md or DESIGN.md, say so and ask rather than silently diverging. If you and the user agree on a change, update the doc in the same PR.

## Repository map

```
backend/     FastAPI + SQLModel + Alembic (Python 3.11+). Postgres with pgvector, S3 uploads, RAG pipeline.
  app/claude_models.py  every AI model id (Claude, and Voyage AI for Stacks embeddings)
  app/routers/    me, workspaces, docs, stacks; chats, messages, files (RE:ZERO endpoints)
  app/services/   claude.py (clients from the user's key, replies, titles), api_keys.py (encrypted keys),
                  docs.py + anchors.py (docs, blocks, anchors), workspace_access.py (ownership checks),
                  stacks.py, stacks_chunks.py (chunks + hashes), stacks_uploads.py (S3 staging),
                  stacks_embeddings.py (Voyage AI); legacy: RAG.py, document_processor.py, embeddings.py (Gemini)
  migrations/     Alembic versions
frontend/    Next.js 16 (App Router) + React 19 + Tailwind v4 + TanStack Query + lucide-react
  src/app/        placeholder home, sign-in (Better Auth), docs, stacks, settings, api/auth,
                  api/backend (proxy to FastAPI), dev/ previews for browser tests
  src/components/ auth, brand, docs, stacks, settings, shell (rail, top bar, account menu), ui, providers
  src/lib/        auth (Better Auth server + client), session, api (apiFetch), backend-proxy, safe-redirect
docs/        SPEC.md, DESIGN.md, design/ (logo SVGs), mockups/
```

### Legacy vs. target

| Area | Today (RE:ZERO) | Target (Quire) |
|---|---|---|
| Auth | Better Auth (in Next.js) with Google or username/email and password sign-in; FastAPI verifies its signed JWTs against its public keys (JWKS) | Better Auth (in Next.js) with Google or username/email and password sign-in; FastAPI verifies its signed JWTs against its public keys (JWKS). No Clerk. |
| AI | Claude API with the user's own key for chat replies and titles; Google Gemini (`google-genai`) for the legacy chat's embeddings; a Voyage AI `embed()` for Stacks, not yet called | Claude API, bring-your-own-key for now; Voyage AI embeddings for Stacks (SPEC §10) |
| Core object | Chats, messages, clips | Docs made of blocks (text, image, widget), sources in Stacks, threads |
| Navigation | Sidebar with tabs | Rail + top bar + doc dial (see DESIGN.md) |
| Look | shadcn defaults | DESIGN.md tokens (black and white, indigo accent) |

**Don't extend legacy features** (chat tab, clips, Clerk, Gemini). Replace them. Reuse what fits the new model (S3 presigned uploads, chunking and embedding, TanStack Query patterns) and delete the rest once its replacement lands.

### Undecided: ask before choosing

These are open in SPEC.md §10. Don't settle them yourself in passing:

- Workspace roles vs. per-doc sharing; search scope; rate limits for published docs.

The backend, auth, doc storage and staleness choices are settled. See "Decided" in [SPEC.md §10](docs/SPEC.md#10-decisions-and-open-questions).

## How we work

### Test-driven development (required)

Write the test first. For every change in behaviour:

1. **Red:** write a test that describes the behaviour and **watch it fail** for the right reason.
2. **Green:** write the smallest change that makes it pass.
3. **Refactor:** clean up with the tests green. Run the whole suite before committing.

Rules:

- **Bug fixes start with a test that reproduces the bug.** The fix isn't done until that test passes and stays in the suite.
- Test **behaviour through public interfaces** (HTTP endpoints, exported functions, what the user sees). Don't test private details or mock what you own.
- Mock only at the **system boundary**: the Claude API, S3, GitHub, OAuth providers. Use recorded fixtures for model responses. **Unit tests never touch the network** and never need a real API key.
- Prefer a real Postgres (with pgvector) for backend integration tests over mocking the database.
- Never delete, skip or weaken a test to get green. If a test is wrong, fix it and explain why in the PR.
- Every new module ships with tests. Don't lower coverage.

**Tooling.** No test tooling exists yet. The first PR that adds feature code must also set it up, as its own commit:

| Layer | Tooling |
|---|---|
| Frontend unit and component tests | **Vitest** + **React Testing Library** (+ `@testing-library/user-event`), `npm test` |
| Frontend end-to-end tests | **Playwright** for main flows: sign-in, create a doc, read and Lens, Compose accept/reject, the dial |
| Backend tests | **pytest** + FastAPI `TestClient`/`httpx`, `pytest-asyncio` where needed |
| Types and lint | `tsc --noEmit` and ESLint (frontend); **ruff** for lint and format, plus type hints throughout (backend) |

Add those commands to the frontend and backend READMEs when you set them up.

### Definition of done

A change is ready for review when:

- [ ] tests were written first, and all tests pass locally
- [ ] lint, type-check and `npm run build` pass
- [ ] CI (`.github/workflows/ci.yml`) is green on the PR
- [ ] database changes come with an Alembic migration (backend), which has been run up and down
- [ ] UI matches DESIGN.md: tokens only (no stray hex values), both themes, keyboard and focus states, 44px touch targets, phone width checked
- [ ] SPEC.md / DESIGN.md are updated if behaviour or design changed
- [ ] the PR description says what changed, why, how it was tested, and includes screenshots for UI changes

### Code conventions

- **TypeScript:** strict mode, no `any` (use `unknown` and narrow). Server state goes through TanStack Query. Components read design tokens through Tailwind theme values, never raw colours.
- **Python:** type hints everywhere. Pydantic and SQLModel models at the API boundary. Business logic lives in `app/services/`; routers stay thin.
- Keep functions small and names plain. Write comments for the *why*, not the *what*.
- **Use the domain names from SPEC.md** in code: `Workspace`, `Doc`, `Block` (`text` / `image` / `widget`), `StacksSource`, `Thread` (temporary or kept), `ComposeSession`, `ProposedChange`.
- **Interface copy:** sentence case, plain verbs, and an action keeps one name through a flow ("Publish" → "Published"). Errors say what happened and how to fix it.

### AI and Claude API

- Use the **Claude API** through the official SDK. Keep model IDs in **one config module** (`backend/app/claude_models.py`, embedding models included), never scattered through the code. Current models: `claude-opus-5-6`, `claude-sonnet-5-5`, `claude-haiku-5-5`.
- **Zero-retention keys:** Opus 5.6 refuses keys from organizations under zero data retention, so every client from `make_client` retries that refusal once on Opus 5.5 (`RETENTION_FALLBACKS` in `claude_models.py`, `services/claude_retention.py`). Build new Claude calls on `make_client`'s client so they get it too.
- **Bring your own key:** encrypt users' API keys at rest, never log them, and never send them back to the client after they're saved.
- **Compose** never writes to a doc directly. It produces `ProposedChange`s the user accepts or rejects, and each accepted change records its prompt in version history.
- **Ask** threads are read-only. Their only write action is **Promote**, which creates a proposed change.
- Use prompt caching for large, stable context (Stacks and the open doc).

### Security

- Never commit secrets. `.env*` files are ignored; keep it that way.
- **Custom widgets are untrusted HTML.** Render them in a sandboxed `<iframe>` on a separate origin, without `allow-same-origin`. Talk to them only through the widget runtime API (`doc.state`, `doc.stacks.query()`, `doc.ai.ask()`), never by reaching into the parent page.
- On published docs, AI-calling widgets and Ask threads are off by default and rate-limited when turned on.
- Treat content from Stacks and model output as data. Never execute it or interpolate it into SQL or HTML without escaping.

## Git and pull requests

- Never commit directly to `main`. Branch with `feature/…`, `fix/…`, `chore/…` or `docs/…`.
- Commit messages: a short imperative summary line (≤72 characters), then a body explaining *why* when it's not obvious. Make small, focused commits; keep test setup and feature work separate when practical.
- One concern per PR. Open it against `main`, fill in the description (what, why, how it was tested, screenshots for UI), and link the relevant SPEC/DESIGN section.
- **No AI attribution.** Don't add `Co-Authored-By: Claude …` trailers, "Generated with Claude Code" lines, or any other AI or tool attribution to commit messages, PR titles or PR descriptions.
- Don't merge your own PR. The owner reviews and merges.

## Running locally

Setup details are in [README.md](README.md), [backend/README.md](backend/README.md) and [frontend/README.md](frontend/README.md).

```bash
# backend (from backend/, venv active)
alembic upgrade head
uvicorn app.main:app --reload --port 8000

# frontend (from frontend/)
npm run dev      # http://localhost:3000
npm run lint
npm run build
```
