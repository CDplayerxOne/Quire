import type { Metadata } from "next";

import { DocScreen } from "@/components/docs/DocScreen";
import { docHref } from "@/components/docs/docs-api";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Doc · Quire" };

interface Props {
  params: Promise<{ docId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function DocPage({ params, searchParams }: Props) {
  const { docId } = await params;
  const session = await requireSession(docHref(docId));
  const startEditing = (await searchParams).edit === "1";
  return <DocScreen docId={docId} accountName={session.user.name} startEditing={startEditing} />;
}
