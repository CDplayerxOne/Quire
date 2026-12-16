<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- Keep the managed block above exactly as it is. `next dev` checks for it and rewrites this file (and creates a CLAUDE.md) if it's missing or changed. Write frontend notes below it. -->

# Frontend notes

The project-wide rules are in the root [AGENTS.md](../AGENTS.md): read it first. It covers TDD, the definition of done, git/PR rules (no AI attribution) and security. This file only adds what's specific to `frontend/`.

## Stack

- **Next.js 16** (App Router) and **React 19**. Read the bundled docs mentioned above before using any Next.js API; in particular, request middleware (none today) would live in `src/proxy.ts`.
- **Tailwind CSS v4**. It's configured in CSS (`src/app/globals.css` with `@theme`); there's no `tailwind.config.js`.
- **TanStack Query** for server state (`src/components/providers/ReactQueryProvider.tsx`).
- **shadcn/ui**-style primitives in `src/components/ui`, with `cn()` in `src/lib/utils.ts`. Icons come from **lucide-react**.
- Path alias: `@/*` → `src/*`. TypeScript runs in `strict` mode.

## Sign-in

The RE:ZERO pages (dashboard, workspace chat, files and clips) and Clerk have been removed. Sign-in is Better Auth: the server instance is in `src/lib/auth.ts`, the browser client in `src/lib/auth-client.ts`, and `src/lib/session.ts` has `getSession()`, `requireSession()` and `getApiToken()` for server components. Don't reintroduce Clerk; a test under `src/` fails if anything imports it.

## Applying the design system

[docs/DESIGN.md](../docs/DESIGN.md) is the spec and [docs/mockups/](../docs/mockups/README.md) are the reference screens.

- Define the `--q-*` tokens from DESIGN.md as CSS variables in `globals.css`: dark on `:root`, light on `[data-theme="light"]`. Map them into Tailwind with `@theme` so components use classes like `bg-ground`, `text-muted` and `border-line`. **No hex values in components.**
- Load **Instrument Sans** (variable `wdth` and `wght`) and **JetBrains Mono** with `next/font/google`, and expose them as `--font-sans` / `--font-mono`. Headings use `font-stretch` 85–88%.
- Logo: use the files in [docs/design/](../docs/design/). Copy what you need into `public/` or build an inline SVG component from them.
- Build shared pieces (rail, top bar, doc dial, section markers, buttons, chips, thread card, diff block) as components in `src/components/`, and reuse them instead of restyling inline.
- Before a UI PR, check: dark and light themes, keyboard-only use (focus ring visible), phone width, and `prefers-reduced-motion`.

## Testing

- **Vitest + React Testing Library** (jsdom) for unit and component tests. Put tests next to their code as `*.test.ts(x)`. Query by role and label, not test IDs or classes. Config: `vitest.config.mts` and `vitest.setup.ts` (jest-dom matchers, cleanup after each test, the MSW server from `src/test/msw.ts`). Render Query components with `renderWithQuery` from `src/test/render.tsx`.
- **Playwright** for main user flows, in `e2e/`. It starts `next dev` on port 3100 and runs a desktop and a phone (Pixel 7) project. Install the browser once with `npx playwright install chromium`.
- Mock the backend at the network boundary with MSW (`server.use(...)`), never by stubbing TanStack Query. Browser code calls the API with `apiFetch` from `src/lib/api.ts`, through the `/api/backend` proxy.
- Tests that need Node rather than a DOM (for example reading files) start with `// @vitest-environment node`.

```bash
npm test           # Vitest, once
npm run test:watch # Vitest in watch mode
npm run test:e2e   # Playwright
npm run typecheck  # next typegen && tsc --noEmit
```

Node 22.22 or newer is required (Vitest 5 and jsdom 31 need it); `.nvmrc` pins Node 22.

## Commands

```bash
npm run dev      # http://localhost:3000
npm run lint
npm run build
npm test
npm run test:e2e
npm run typecheck
```
