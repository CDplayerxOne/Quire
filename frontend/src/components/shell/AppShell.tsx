import type { ReactNode } from "react";

const CONTENT_ID = "content";

export interface AppShellProps {
  /** Usually a Rail. */
  rail: ReactNode;
  /** Usually a TopBar. */
  topBar: ReactNode;
  /** Prevent edits or top-bar navigation while sign-out is pending. */
  contentInert?: boolean;
  children: ReactNode;
}

/**
 * The signed-in page frame (DESIGN.md, Layout): a 64px rail that stays put while
 * the page scrolls, and the top bar above the page's main content.
 */
export function AppShell({ rail, topBar, contentInert, children }: AppShellProps) {
  return (
    <div className="grid min-h-dvh grid-cols-[64px_minmax(0,1fr)]">
      <a
        href={`#${CONTENT_ID}`}
        className="sr-only z-30 rounded-lg bg-fg text-sm font-semibold text-ground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <div className="sticky top-0 z-10 h-dvh">{rail}</div>
      <div className="flex min-w-0 flex-col" inert={contentInert}>
        {topBar}
        {/* tabIndex -1 lets the skip link move focus here. */}
        <main id={CONTENT_ID} tabIndex={-1} className="min-w-0 flex-1 focus:outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}
