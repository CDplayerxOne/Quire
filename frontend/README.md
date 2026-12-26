# Quire frontend

The Next.js 16 frontend for Quire (App Router, React 19, Tailwind CSS v4, TanStack Query). Read [AGENTS.md](AGENTS.md) and the root [AGENTS.md](../AGENTS.md) before changing code. The legacy RE:ZERO pages are gone. Today the app has sign-in, the Docs screens (list, read and edit), Stacks (the source list), Settings (your Claude key) and a placeholder home page. Browser code reaches FastAPI only through the `/api/backend` proxy, which forwards the `me`, `workspaces` and `docs` routes.

## Setup

Install Node.js 22.22 or newer (`.nvmrc` pins Node 22), then install the dependencies. The commands are the same on Windows, macOS and Linux:

```powershell
npm ci
```

Create `.env.local` in this directory with the sign-in variables below and `API_URL` (see [Calling the API](#calling-the-api)). The browser reaches the backend through the Next.js server, and sign-in uses the backend's database and its migrations. See [backend/README.md](../backend/README.md) for PostgreSQL, migrations and the backend's own configuration.

### Sign-in (Better Auth)

Quire signs people in through [Better Auth](https://www.better-auth.com/), which runs inside Next.js at `/api/auth/*`, with Google or with a username or email and a password. Put these in `.env.local`:

```env
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/rezero
BETTER_AUTH_SECRET=<random string of at least 32 characters>
BETTER_AUTH_URL=http://localhost:3000
GOOGLE_CLIENT_ID=<OAuth client ID>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<OAuth client secret>
API_URL=http://localhost:8000
```

| Variable | What it is |
|---|---|
| `DATABASE_URL` | The same Postgres database as the backend. The backend's SQLAlchemy form (`postgresql+psycopg://…`) works; the driver part is stripped for Node. |
| `BETTER_AUTH_SECRET` | Signs and encrypts session cookies, and encrypts the API token signing keys. Generate one with `openssl rand -base64 32`. |
| `BETTER_AUTH_URL` | The address the app is served from, without a trailing slash. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | A Google OAuth client of type "Web application" from the [Google Cloud console](https://console.cloud.google.com/apis/credentials). |
| `API_URL` | Where the Next.js server reaches the FastAPI backend, without a trailing slash. Defaults to `http://localhost:8000`; set it wherever the app is deployed. Server-only: it isn't sent to the browser. |

In the Google OAuth client, add `http://localhost:3000` as an authorised JavaScript origin and `http://localhost:3000/api/auth/callback/google` as an authorised redirect URI (use your own `BETTER_AUTH_URL` in other environments).

#### Password sign-in

Anyone can create an account at `/sign-in?mode=sign-up` with a username, an email and a password, and then sign in with the username or the email.

- A username is required. Usernames are 3 to 30 letters, numbers, `_` or `.`, and unique regardless of case. They're stored lowercase in `username`; `displayUsername` keeps the case as typed and may differ from the username only in case.
- Passwords are 8 to 128 characters.
- Because a password account's email isn't verified, Better Auth won't join a Google sign-in to it, even with the same address: Google sign-in is refused with `account_not_linked` and the sign-in page explains it. A Google sign-in joins an existing user only when both Google and that user have the email verified. Signing up with a password for an email that already has an account is refused too.
- Better Auth's rate limit is on only when `NODE_ENV` is `production`: each sign-in and sign-up path allows 3 requests per 10 seconds from one IP address. The counts are kept in memory, so they reset on restart and aren't shared between server instances. The IP address comes from `x-forwarded-for`, which must hold exactly one address; behind a proxy that appends addresses, set `advanced.ipAddress` in `src/lib/auth.ts`, or every visitor shares one count.

**Known gaps.** There's no email service yet, so emails aren't verified (`emailVerified` stays false for password accounts) and there's no password reset: someone who forgets their password can't get back in, and someone who registers another person's address first blocks that person's Google sign-in with it until the account is removed. Sign-up says when an email or username is already taken, and `/api/auth/is-username-available` answers for any username, so both reveal which ones are registered.

None of these are needed to build the app or run the tests: the auth instance is created the first time a request uses it, and a missing variable is named in the error then. Pages that only look for a session don't need them either while nobody is signed in.

Better Auth keeps its data in `auth_user`, `auth_session`, `auth_account`, `auth_verification` and `auth_jwks` (prefixed because the backend already has a `user` table). The username plugin adds two nullable text columns to `auth_user`: `username` (with a unique index) and `displayUsername`. The backend's Alembic migrations create those tables and columns, and Better Auth refuses requests while a column is missing: run `alembic upgrade head` in `backend/` (see [backend/README.md](../backend/README.md)). Don't run Better Auth's own `migrate` or `generate` commands; Alembic owns the schema.

### Calling the API

Browser code calls the API through Next.js, never FastAPI directly. `apiFetch` in `src/lib/api.ts` requests `/api/backend/<path>` on the app's own origin; the route handler in `src/app/api/backend/[...path]/route.ts` (logic in `src/lib/backend-proxy.ts`) then:

- answers 401 `{"detail": "Your session ended. Sign in again."}` without calling the backend when nobody is signed in;
- refuses with 403 a POST, PUT, PATCH or DELETE that a browser sent from another site (`Sec-Fetch-Site` other than `same-origin`, or an `Origin` that isn't this host), so another site can't write as the user;
- forwards only paths under `me`, `workspaces`, `docs`, `stacks` and `compose` (anything else, including the legacy `files`, `chats` and `messages`, is a 404), refusing empty, `.` and `..` segments and encoded slashes;
- gets a fresh API token with `getApiToken()` for every request and sends it to `API_URL` as `Authorization: Bearer <token>`, with the method, query string, body, `content-type` and `accept`, and nothing else from the browser (no cookies);
- passes back the status, the body and the content type only (no `Set-Cookie`), or 502 `{"detail": "Couldn't reach Quire's server. Try again."}` when the backend can't be reached in time or answers with a redirect;
- gives each request 30 seconds, reading the body included, except the doc's three streams (exactly `POST docs/<id>/compose/stream`, `POST docs/<id>/ask/stream` and `POST workspaces/<id>/docs/build/stream`), which get 15 minutes; a request still running at its limit is stopped, and so is one whose browser goes away (closed tab, cancelled read), so the backend isn't left writing to nobody;
- passes a `text/event-stream` answer through chunk by chunk as the browser reads it, marked `Cache-Control: no-store, no-transform` (so compression doesn't hold it back) and `X-Accel-Buffering: no` (so nginx-style proxies don't either);
- marks every answer `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`, so nothing the backend returns (FastAPI's own Swagger page is at `/docs`) can run as a page on Quire's origin.

```ts
import { ApiError, apiFetch } from "@/lib/api";

const doc = await apiFetch<DocRead>(`/docs/${id}`);
await apiFetch(`/docs/${id}`, { method: "PATCH", json: { title, blocks, revision } });
```

`apiFetch` returns the parsed JSON (undefined for 204) and throws `ApiError` with `status` and `detail`: FastAPI's message when it's a plain string, which can be shown as-is, otherwise null. A network failure is `status` 0. Encode ids you put in a path with `encodeURIComponent`; a path that resolves outside `/api/backend/` (for example through `..`) throws a `TypeError` before anything is sent. Use it from TanStack Query hooks; to reach a new backend router, add its first path segment to the list in `backend-proxy.ts`.

#### Tokens

The backend doesn't read the session cookie. Instead, Better Auth's JWT plugin issues short-lived tokens that the FastAPI backend verifies. `emailVerified` is false for password accounts, so don't trust `email` to match an existing record unless it's true:

| | |
|---|---|
| Algorithm | EdDSA with an Ed25519 key, `kid` in the header |
| Public keys (JWKS) | `GET /api/auth/jwks` |
| `iss` | `BETTER_AUTH_URL` |
| `aud` | `quire-api` |
| `exp` | 15 minutes after issue |
| Claims | `sub` (the Better Auth user id), `email`, `emailVerified`, `name` |

On the server, `getApiToken()` from `src/lib/session.ts` returns a token for the signed-in user (or `null`); send it as `Authorization: Bearer <token>`. In the browser, `GET /api/auth/token` returns `{ token }`, but browser code should use `apiFetch` instead, so no token sits in page JS. Get a new token for each request rather than storing one. The signing keys are kept, encrypted with `BETTER_AUTH_SECRET`, in `auth_jwks`, so changing the secret means clearing that table.

To see the sign-in page, run `npm run dev` and open [http://localhost:3000/sign-in](http://localhost:3000/sign-in). It renders without any of the variables above; signing in or creating an account needs them.

## Run locally

```powershell
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Once signed in, save your Claude API key at [http://localhost:3000/settings](http://localhost:3000/settings) (linked from the home page); it needs the backend running. Available scripts:

```text
npm run dev        Start the development server
npm run build      Build the production application
npm run start      Start the production server
npm run lint       Run ESLint
npm run typecheck  Generate Next.js route types, then run tsc --noEmit
npm test           Run the Vitest unit and component tests once
npm run test:watch Run Vitest in watch mode
npm run test:e2e   Run the Playwright end-to-end tests
```

## Testing

Unit and component tests use **Vitest** with **React Testing Library** (jsdom). They sit next to the code as `*.test.ts(x)`.

End-to-end tests use **Playwright** and live in `e2e/`. Playwright starts `next dev` on port 3100 and runs each test on a desktop and a phone (Pixel 7) viewport. Install the browser once:

```powershell
npx playwright install chromium
npm run test:e2e
```

Unit tests never touch the network or need real API keys. Mock the backend with [MSW](https://mswjs.io/): `server` from `src/test/msw.ts` starts with no handlers and fails any request that no handler answers, so each test adds its own with `server.use(http.get("*/api/backend/...", ...))`. Render components that use TanStack Query with `renderWithQuery(ui)` from `src/test/render.tsx`, which gives each test a fresh `QueryClient` without retries and returns it.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, the build and the Playwright tests on every pull request.
