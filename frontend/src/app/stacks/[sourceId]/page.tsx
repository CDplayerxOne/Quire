import type { Metadata } from "next";

import { SourceScreen } from "@/components/stacks/SourceScreen";
import { sourceHref } from "@/components/stacks/stacks-api";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Source · Quire" };

export default async function SourcePage({ params }: Pick<PageProps<"/stacks/[sourceId]">, "params">) {
  const { sourceId } = await params;
  const session = await requireSession(sourceHref(sourceId));
  return <SourceScreen sourceId={sourceId} accountName={session.user.name} />;
}
