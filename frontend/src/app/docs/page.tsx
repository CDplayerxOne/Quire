import type { Metadata } from "next";

import { DocsHome } from "@/components/docs/DocsHome";
import { docsHref } from "@/components/docs/docs-api";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Docs · Quire" };

type SearchParams = Record<string, string | string[] | undefined>;

// A repeated parameter is ambiguous, so it counts as missing.
function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export default async function DocsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const workspaceId = single((await searchParams).workspace);
  const session = await requireSession(workspaceId ? docsHref(workspaceId) : "/docs");
  return <DocsHome workspaceId={workspaceId} accountName={session.user.name} />;
}
