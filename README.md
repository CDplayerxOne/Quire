# Quire

**Quire is an AI-native home for interactive documents.** Put your sources in Stacks, build docs from them block by block, and ask questions about them in the margin.

Quire is built for reading first. A doc should feel like a well-formatted Claude response, not a database page: one calm column, with rich text, images and live HTML widgets. Students use it to turn course material into study guides. Developers use it to keep specs, progress and repository docs in one place.

> **Status: being rebuilt.** This repository started as **RE:ZERO**, a workspace-based chat and RAG app, and is now becoming Quire. The product and design are settled (see the documents below). RE:ZERO's chat and file features are gone; its users and workspaces remain while Quire's docs, Stacks and Compose are built on them. The setup instructions further down describe the code as it runs today.

## How Quire works

- **Workspaces** hold your docs, Stacks and your settings.
- **Stacks:** PDFs, slides, URLs, images and GitHub repos. A repo can be a *source* (synced, cited and checked for staleness) or a *link only*.
- **Docs** are built from blocks: flowing text, images, and widgets (built-in or generated). They open in read mode; editing is a toggle.
- **Compose** is the AI that writes. It creates and reorganizes docs, but every change arrives as a diff you accept or reject.
- **Ask** is the AI that explains. Highlight text, ask in the margin, and promote a good answer into the doc. Threads are temporary unless you keep them.
- **Lens** shows the trust layer on demand: where each passage came from, which sections may be out of date because a source changed, and every thread.
- **The doc dial:** there's no sidebar. Hover the Docs icon and turn a circular dial to switch between docs.

## Documentation

| Document | Contents |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Product spec: concepts, behaviour, decisions and open questions |
| [docs/DESIGN.md](docs/DESIGN.md) | Design system: tokens, typography, components, logo, accessibility |
| [docs/mockups/](docs/mockups/README.md) | Reference screens for the v1 UI |
| [AGENTS.md](AGENTS.md) | How to contribute: TDD, definition of done, conventions, git and PR rules |
| [frontend/AGENTS.md](frontend/AGENTS.md) | Frontend specifics: Next.js 16, Tailwind v4, applying the design system |

## Stack

| | Today (RE:ZERO) | Planned for Quire |
|---|---|---|
| Frontend | Next.js 16, React 19, Tailwind v4, TanStack Query | Same, styled with the Quire design system |
| Backend | FastAPI, SQLModel, Alembic, Postgres + pgvector, S3 | FastAPI, SQLModel, Alembic, Postgres + pgvector, S3 (kept) |
| Auth | Better Auth in Next.js with Google sign-in; FastAPI verifies its signed JWTs | Better Auth in Next.js with Google sign-in; FastAPI verifies its signed JWTs |
| AI | Claude API with each user's own key for Compose's proposed doc changes; Voyage AI embeddings for Stacks sources | Claude API, bring your own key; Voyage AI embeddings for Stacks |

## Current implementation (RE:ZERO)

RE:ZERO's pages (dashboard, workspace chat, files and clips) were removed from the frontend, and its chat, message and file endpoints, their tables and the Gemini embeddings from the backend (2026-12-22). What's left of it:

- **Users:** the backend creates a user row on the first request that carries a valid Better Auth token (`GET /me` returns it).
- **Workspaces:** the `/workspaces` routes, which still answer `403` (not `404`) for a workspace that isn't yours.

## Running the current code

### Prerequisites

Install the following before starting the application:

- Python 3.11 or newer
- Node.js 20 or newer and npm
- PostgreSQL with the `pgvector` extension
- An AWS S3 bucket
- A Google OAuth client for sign-in (see [frontend/README.md](frontend/README.md#sign-in-better-auth))

### Setup

Choose the instructions for your operating system. The environment variable names and application commands are the same on every platform.

#### 1. Install dependencies

##### Windows

Create the backend virtual environment and install its dependencies:

```powershell
cd backend
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

Install the frontend dependencies in a second terminal:

```powershell
cd frontend
npm install
```

##### macOS and Linux

From the repository root, create the backend virtual environment and install its dependencies:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Install the frontend dependencies in a second terminal:

```bash
cd frontend
npm install
```

#### 2. Configure PostgreSQL and backend services

Create a PostgreSQL database named `rezero` and enable `pgvector`.

On macOS with Homebrew:

```bash
brew install postgresql@16 pgvector
brew services start postgresql@16
createdb rezero
psql rezero -c "CREATE EXTENSION IF NOT EXISTS vector;"
```

On Debian or Ubuntu Linux, install PostgreSQL and the pgvector package matching your PostgreSQL version:

```bash
sudo apt update
sudo apt install postgresql postgresql-contrib postgresql-16-pgvector
sudo systemctl enable --now postgresql
sudo -u postgres createdb rezero
sudo -u postgres psql rezero -c "CREATE EXTENSION IF NOT EXISTS vector;"
```

If your distribution uses a different PostgreSQL version, replace `postgresql-16-pgvector` with the matching package name. The SQL commands can also be run from `psql` on Windows:

```sql
CREATE DATABASE rezero;
\c rezero
CREATE EXTENSION IF NOT EXISTS vector;
```

Create [backend/.env](backend/.env) with your local database and service credentials:

```env
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/rezero
BETTER_AUTH_URL=http://localhost:3000
VOYAGE_API_KEY=...
API_KEY_ENCRYPTION_KEYS=...
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
BUCKET_NAME=your-s3-bucket
```

Update `DATABASE_URL` and the service credentials for your environment. Claude calls use each person's own saved API key, so there's no Claude key here. `VOYAGE_API_KEY` is the server's own key for embedding Stacks sources; without it the API still starts, sources are still saved, and their status says indexing isn't set up. The AWS variables use the standard names recognized by boto3. `API_KEY_ENCRYPTION_KEYS` encrypts the Claude API keys people save; generate one with the command in [backend/README.md](backend/README.md#claude-api-keys).

Apply the existing database migrations:

On Windows:

```powershell
cd backend
.venv\Scripts\Activate.ps1
alembic upgrade head
```

On macOS or Linux:

```bash
cd backend
source .venv/bin/activate
alembic upgrade head
```

#### 3. Configure the frontend

Create [frontend/.env.local](frontend/.env.local):

```env
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/rezero
BETTER_AUTH_SECRET=<random string of at least 32 characters>
BETTER_AUTH_URL=http://localhost:3000
GOOGLE_CLIENT_ID=<OAuth client ID>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<OAuth client secret>
API_URL=http://localhost:8000
```

Sign-in uses Better Auth with Google. [frontend/README.md](frontend/README.md#sign-in-better-auth) explains each variable and how to set up the Google OAuth client. `API_URL` is where the Next.js server reaches the backend; the browser never calls it directly (see [Calling the API](frontend/README.md#calling-the-api)).

### Run locally

Start the backend in one terminal on Windows:

```powershell
cd backend
.venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --port 8000
```

On macOS or Linux:

```bash
cd backend
source .venv/bin/activate
uvicorn app.main:app --reload --port 8000
```

Start the frontend in a second terminal on any platform:

```powershell
cd frontend
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The backend API runs at [http://localhost:8000](http://localhost:8000), with interactive documentation at [http://localhost:8000/docs](http://localhost:8000/docs) when `APP_ENV=development` is set in `backend/.env`. Production leaves `APP_ENV` unset, which turns the documentation off.

### Troubleshooting

If the backend cannot connect to PostgreSQL, verify that PostgreSQL is running, the `rezero` database exists, the `DATABASE_URL` in [backend/.env](backend/.env) is correct, and the `vector` extension is enabled.

If authentication or PDF uploads fail, verify the `BETTER_AUTH_URL` and S3 values in [backend/.env](backend/.env) and the sign-in values in [frontend/.env.local](frontend/.env.local).
