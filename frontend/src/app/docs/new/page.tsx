import type { Metadata } from "next";

import { buildHref } from "@/components/docs/build-api";
import { BuildScreen } from "@/components/docs/BuildScreen";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "New doc · Quire" };

type SearchParams = Record<string, string | string[] | undefined>;

// A repeated parameter is ambiguous, so it counts as missing.
function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/**
 * /docs/new?workspace=<id>: build a new doc from a brief. A static segment, so
 * it's matched before /docs/[docId].
 */
export default async function NewDocPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const workspaceId = single((await searchParams).workspace);
  const session = await requireSession(workspaceId ? buildHref(workspaceId) : "/docs/new");
  return <BuildScreen workspaceId={workspaceId} accountName={session.user.name} />;
}
