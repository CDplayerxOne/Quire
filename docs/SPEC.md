# Quire — Product Spec (draft)

> An AI-native home for interactive documents. Put your sources in Stacks, build documents from them, and question them in the margin.
> Working codename: **Quire** (a gathered set of pages, in bookbinding). Replaces RE:ZERO.

Status: **concept locked, pre-implementation.** Decisions below were agreed on 2026-12-11.

---

## 1. Positioning

- **What it is:** the main place you keep documentation, for any audience. A student turning course material into study guides and a developer keeping a project's single source of truth do the same thing: put sources in Stacks, then build interactive documents from them.
- **Not Notion or Confluence:** reading comes first, the page stays minimal, the AI writes from your sources, and docs keep themselves current. Reading a Quire doc should feel like reading a well-formatted Claude response, not like working in a database.
- **What sets it apart** (none of it shows until you ask for it):
  1. **Grounded blocks:** content knows which sources in Stacks it came from.
  2. **Living docs:** content built from a source that has since changed is flagged as possibly stale, and the AI offers an update.
  3. **Threads that fold back:** questions asked in the margin can be promoted into the doc.
  4. **Generated widgets:** interactive HTML blocks are content you can create by asking.

## 2. Core concepts

### Workspace
The top-level container. It holds Docs, Stacks, members, the theme and settings.

Navigation (see §11 for the visual design):
- **Left icon rail:** the logo at the top, **Docs** and **Stacks** centered vertically, the account at the bottom. The account button opens Settings and Sign out; either asks before discarding unsaved document edits. (Studio is no longer a tab; see Threads.)
- **No doc sidebar.** A top bar always shows the workspace name and a **New doc** button.
- **Doc dial:** hovering the Docs icon opens a circular dial around the icon. Turn it with the scroll wheel, click a title to open that doc, and type to filter the list. On phones you tap to open it and swipe to turn it.
- **Section markers:** a small list of markers to the left of the reading column shows where you are in the doc and lets you jump to any section.

### Doc
- A flat list per workspace (no nesting for now). Docs can **link to** and **embed** each other.
- **Single-column layout.** Widgets may go wider than the text column.
- **Read mode is the default.** An **Edit toggle** turns on manual editing. Some widgets work in read mode (checking off a checklist, answering a quiz).
- Every doc uses the workspace theme: one default theme plus a few selectable ones.

### Blocks
| Type | Notes |
|---|---|
| **Text** | One flowing chunk of markdown: several paragraphs, headings, lists, code, math. Deliberately *not* one block per paragraph. |
| **Image** | |
| **Widget** | Prebuilt or custom HTML. See §5. |

Threads, citations, diffs and orphaning all anchor to **text ranges inside a block**, not to whole blocks.

### Stacks
Stacks is where a workspace's sources live. Supported in priority order:
1. PDFs, documents, slides
2. URLs
3. GitHub repos, in two modes:
   - **Source:** continuous sync via webhook. Content is indexed, docs can be grounded in it, and staleness is tracked.
   - **Link-only:** a reference you can mention or link to. It is not indexed and docs are never grounded in it.
4. Images
5. YouTube/video: link and metadata only for now. **No paid transcription.**

## 3. The two AIs

The two never get mixed up, because each one is only *able* to do its own job.

### Compose (right sidebar): the AI that writes
- **Scope:** the whole workspace, and it knows which doc is open. It can create, split, merge and reorganize docs, and generate blocks and custom widgets.
- **Never edits silently.** Every change arrives as a **proposed diff** (by block and text range) that you accept or reject.
- **Sessions are short-lived.** Each one starts fresh, with the open doc and Stacks as context. *The doc is the memory.*
- Each accepted diff records **the prompt that caused it** in version history, so the "why" is kept without a chat archive.
- You can **pin** a session to keep it.

### Ask (margin threads): the AI that explains
- Highlight a text range and open a thread about it.
- **Read-only.** It can never change the doc. Its only write action is **Promote**, which turns the thread into a proposed diff (a callout or FAQ block, for example) or into a new doc.
- **Temporary by default:** the thread is gone when you close it unless you mark it permanent or promote it.
- A permanent thread whose anchor text gets rewritten is marked **orphaned**. It is kept, but shown detached.

**One rule for both AIs: everything is temporary unless you choose to keep it.**

## 4. Reading experience

- **Reading is clean.** Citations are small superscripts that show the source excerpt on hover.
- Thread dots and staleness dots appear **only on hover or in Lens**.
- **Lens** (one toggle or key) shows the trust layer: source highlights, stale blocks, every thread including orphaned ones.
- **Mobile:** read-only, and built to look good on phones.

## 5. Widgets

- Run in a **sandboxed iframe on a separate origin**, with the theme injected as CSS variables.
- A small runtime API, roughly:
  - `doc.state`: persisted state. Each widget declares `personal` (per reader, e.g. quiz scores) or `shared` (e.g. a project tracker).
  - `doc.stacks.query()`: read Stacks and workspace data.
  - `doc.ai.ask()`: call the model.
- **Prebuilt for v1:** callout, code, math, Mermaid diagram, table, checklist, flashcards, quiz, timeline, progress/kanban tracker, chart, tabs/accordion, embedded doc, source excerpt.
- **Custom:** generated by Compose, and editable through Compose or as raw HTML in edit mode.

## 6. Creating a doc

1. **Default:** you answer "What should this doc be?" and pick sources from Stacks. Compose then **streams the doc in block by block** while you read it.
2. **Blank doc** is one click away.
3. Templates come later.

## 7. Collaboration and publishing

- Workspace members with roles (owner / editor / viewer). *(Details are open questions.)*
- **Block-level locking** in edit mode. You only see presence and locks ("Corey is editing") **while in edit mode**. Read mode shows no presence.
- **Publishing:** a public, read-only link.
  - Ask threads and AI-calling widgets are **off by default** on published docs. They can be turned on per doc, with rate limits.

## 8. History and export

- **Version history** with restore. It stores accepted diffs together with the Compose prompt that caused each one.
- **Export:** Markdown and PDF.

## 9. Platform and implementation

- **Auth:** Better Auth in Next.js, with Google sign-in or a username or email plus password, to get away from Clerk lock-in. Next.js gets a short-lived signed token (JWT) from Better Auth and sends it to FastAPI, which checks it against Better Auth's public keys.
- **Backend:** keep FastAPI.
- **AI:** Claude API instead of Gemini. **Bring your own key** for now; switch to quotas if Quire ships.
- The RAG and file pipeline can be reused for Stacks.
- The existing *Notes* feature (follow-up chats tied to highlighted text) is an early version of Ask threads.

## 10. Decisions and open questions

### Decided (confirmed by Corey 2026-12-12)

- [x] **Backend:** keep FastAPI.
- [x] **Auth:** Better Auth runs in Next.js with Google sign-in (and password sign-in, below). FastAPI verifies a Better Auth token on each request.
- [x] **API tokens (2026-12-14):** FastAPI verifies Better Auth's signed JWTs (EdDSA, 15 minutes) against its public keys (JWKS). This keeps FastAPI stateless: it never reads the auth tables or shares a secret with Next.js.
- [x] **Auth tables (2026-12-14):** Alembic owns the schema of Better Auth's tables (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `auth_jwks`), so the database has one migration history. Better Auth's own `migrate` is never run against it.
- [x] **Who can sign in (2026-12-14):** any Google account. There is no allowlist or domain limit.
- [x] **Doc storage:** a doc is stored as block JSON. Text blocks hold markdown. Anchors (threads, citations, diffs) are stored as the quoted text plus its offsets and are re-found after edits. An anchor that can't be re-found becomes orphaned, as in §3.
  - **Anchor detail (proposed 2026-12-16, awaiting the owner's approval):** offsets count Unicode code points in the block's markdown. A quote is 1 to 5,000 characters and not only whitespace, stored with up to 32 characters of context before and after it. To re-find an anchor after an edit: if the quote is still at its offsets, it stays there; otherwise the exact occurrence whose context matches for the most characters wins, then the one nearest the old start, then the earliest. There's no fuzzy matching. If the quote can't be found, or its block is gone, the anchor is orphaned (§3). Details and test cases: [backend/README.md](../backend/README.md#anchors).
- [x] **Embeddings (2026-12-15):** Stacks chunks are embedded with Voyage AI, behind one server-side `embed()` that uses the server's own `VOYAGE_API_KEY` (never a user's key). Gemini, used only by the legacy RE:ZERO chat, was removed with it (2026-12-22). Details: [backend/README.md](../backend/README.md#stacks-embedding-boundary-not-yet-connected).
- [x] **AI search scope (decided 2026-12-24; details proposed 2026-12-25):** Compose and Ask search Stacks as well as reading the sources you pick. Picked sources are sent whole; the prompt or question (with its selected text) is embedded as a query and the 8 closest indexed chunks from other sources in the doc's own workspace are sent too, never another workspace. If search can't run (no VOYAGE_API_KEY, Voyage fails, nothing indexed), they use the picked sources only. The doc build reads only picked sources. Details: [backend/README.md](../backend/README.md#stacks-search).
- [x] **Staleness:** detected by hashes of the source chunks content was built from. A changed or missing chunk hash marks that content as possibly stale.
- [ ] **Block sources (proposed 2026-12-25, awaiting the owner's approval):** a text block records the chunks from Stacks that it came from (chunk id, source id, content hash), up to 32. Compose's changes and doc builds fill them in; accepting an edit adds its chunks to the block's; manual edits keep them. Content is possibly stale when its source has no chunk with that hash any more.
- [x] **Naming: sources live in Stacks** (decided 2026-12-13). It replaces the earlier name, which was too close to what Obsidian calls a folder of notes. Write it as a proper name, with no article and a singular verb: "Stacks is where a workspace's sources live", "add it to Stacks", "Open in Stacks". In code a source is a `StacksSource` and widgets read it through `doc.stacks.query()`.
- [x] **Password sign-in (2026-12-14):** username or email plus password, alongside Google. Sign-up is open to anyone. A password account is never joined to a Google account with the same email, whichever came first, and the backend links legacy rows by email only for tokens whose `emailVerified` is true. **Known gap:** no email verification and no password reset until an email service is chosen. Until then a forgotten password can't be recovered, and a password account registered with someone else's address blocks that person's Google sign-in with it until the account is removed.
- [ ] **Promote (proposed 2026-12-25, awaiting the owner's approval):** promoting an Ask answer proposes one inserted quote block (the question in bold, then the answer) after the block the thread was about, or at the top for a thread about the whole doc, carrying the answer's cited chunks as its sources. It's reviewed and accepted like any Compose change and recorded in history with the question as its prompt. Promoting to a new doc comes later.
- [ ] **Compose changes (proposed 2026-12-22, awaiting the owner's approval):** a change edits a range of a text block, inserts a text block or deletes a block; accepting needs the doc's current revision and re-finds the range as anchors do; each accepted change is kept in the doc's history with its prompt. Restore and history for manual edits come later. Details: [backend/README.md](../backend/README.md#compose-api).
- [ ] **Ask threads (proposed 2026-12-24, awaiting the owner's approval):** temporary and stored nowhere; Ask reads the open doc, the sources the user picks and what search finds (see AI search scope), and cites them by Stacks chunk, so a citation opens its passage and can later be checked for staleness by chunk hash. Keep and orphaning come later.

### Open

- [ ] Workspace roles: per-workspace only, or per-doc sharing as well?
- [ ] Command palette scope.
- [ ] Rate limiting and abuse protection for published docs that have AI turned on.

## 11. Visual identity (decided 2026-12-12)

- **Logo:** a ring with a ribbon bookmark tilted 45°, so the ribbon is the Q's tail and cuts into the ring where it crosses. The ring is in the base colour and the ribbon in the accent. Wordmark: lowercase "quire" in condensed Instrument Sans.
- **Palette:** black and white are the base colours, with neutral greys in between (no blue tint). There is a dark theme on true black and a light theme on white. The warm "paper" look can be one of the optional themes.
- **Accent:** electric indigo, `#6E7BFF` on dark and `#4152F0` on light. It means **"you are here"**: the logo's ribbon, the dial's selection mark, the current-section marker, text selection and focus rings. Main buttons stay black and white. Status colours (stale, inserted, deleted) appear only in Lens and in diffs.
- **Type:** Instrument Sans for both interface and reading text, condensed for headings. JetBrains Mono only for code.
- **Dial build notes:** use a smaller radius than the mockup, or make the inside of the semicircle scrollable, so the dial fits on smaller screens. Turn on type-to-filter for large workspaces (crowding starts around 30 docs).
