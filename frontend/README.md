# Quire frontend

The Next.js 16 frontend for Quire (App Router, React 19, Tailwind CSS v4, TanStack Query). Read [AGENTS.md](AGENTS.md) and the root [AGENTS.md](../AGENTS.md) before changing code. Much of the code here is still the legacy RE:ZERO app (Clerk sign-in, chats and clips) and is being replaced.

## Setup

Install Node.js 22.22 or newer (`.nvmrc` pins Node 22), then install the dependencies. The commands are the same on Windows, macOS and Linux:

```powershell
npm ci
```

Create `.env.local` in this directory:

```env
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
NEXT_PUBLIC_API_URL=http://localhost:8000
```

The backend must be running separately. See [backend/README.md](../backend/README.md) for PostgreSQL, migrations, Clerk, Gemini and S3 configuration.

## Run locally

```powershell
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Available scripts:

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

Unit tests never touch the network or need real API keys.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, the build and the Playwright tests on every pull request.
