import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AccountButton } from "@/components/shell/AccountButton";
import { AppShell } from "@/components/shell/AppShell";
import { Rail } from "@/components/shell/Rail";
import { TopBar } from "@/components/shell/TopBar";

export const metadata: Metadata = {
  title: "Shell preview · Quire",
  robots: { index: false },
};

const PREVIEW_HREF = "/dev/shell";

// Neutral placeholder data. Nothing here is real or saved.
const workspaces = [
  { id: "preview", name: "Preview workspace", href: PREVIEW_HREF },
  { id: "second", name: "Second workspace", href: PREVIEW_HREF },
  { id: "third", name: "Third workspace", href: PREVIEW_HREF },
];

/**
 * A development-only preview of the app shell, until the doc list gives it a real
 * home under /workspace. It 404s in production builds.
 */
export default function ShellPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <AppShell
      rail={
        <Rail
          active="docs"
          docsHref={PREVIEW_HREF}
          stacksHref={PREVIEW_HREF}
          account={<AccountButton name="Preview user" />}
        />
      }
      topBar={<TopBar workspace={workspaces[0]} workspaces={workspaces} location="Shell preview" />}
    >
      <div className="mx-auto max-w-[680px] px-8 py-16">
        <h1 className="mb-3.5 text-5xl leading-none font-semibold tracking-tight text-fg">
          Shell preview
        </h1>
        <p className="text-muted">
          The rail and top bar with placeholder data. This page only exists in development.
        </p>
      </div>
    </AppShell>
  );
}
