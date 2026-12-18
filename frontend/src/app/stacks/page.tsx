import type { Metadata } from "next";

import { stacksHref } from "@/components/docs/docs-api";
import { StacksHome } from "@/components/stacks/StacksHome";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Stacks · Quire" };

export default async function StacksPage({ searchParams }: Pick<PageProps<"/stacks">, "searchParams">) {
  const { workspace } = await searchParams;
  const workspaceId = typeof workspace === "string" && workspace ? workspace : undefined;
  const session = await requireSession(workspaceId ? stacksHref(workspaceId) : "/stacks");
  return <StacksHome workspaceId={workspaceId} accountName={session.user.name} />;
}
