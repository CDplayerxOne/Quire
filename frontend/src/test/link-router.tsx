import type { NextRouter } from "next/router";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import type { ReactNode } from "react";
import { vi } from "vitest";

/**
 * A router for clicking `next/link` in tests. Under Vitest, `next/link` is its
 * pages-router build, which reads this context and does nothing on click without
 * one. With it, a click runs the link's `onNavigate` (as the App Router's Link
 * does) and then calls `push` here instead of navigating.
 */
export function createLinkRouter() {
  const push = vi.fn<(url: string, as?: string, options?: object) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  const router = {
    push,
    replace: vi.fn(() => Promise.resolve(true)),
    prefetch: vi.fn(() => Promise.resolve()),
    beforePopState: vi.fn(),
  } as unknown as NextRouter;

  function wrapper({ children }: { children: ReactNode }) {
    return <RouterContext.Provider value={router}>{children}</RouterContext.Provider>;
  }

  return { push, wrapper };
}
