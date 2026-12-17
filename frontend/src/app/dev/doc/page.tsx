import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { DocScreen } from "@/components/docs/DocScreen";

export const metadata: Metadata = {
  title: "Doc preview · Quire",
  robots: { index: false },
};

/** The doc the preview opens. End-to-end tests mock the API for this id. */
const PREVIEW_DOC_ID = "00000000-0000-4000-8000-000000000001";

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * A development-only doc screen with no sign-in, so end-to-end tests can open
 * it with the API mocked at /api/backend. It 404s in production builds.
 */
export default async function DocPreviewPage({ searchParams }: Props) {
  if (process.env.NODE_ENV === "production") notFound();
  const startEditing = (await searchParams).edit === "1";
  return <DocScreen docId={PREVIEW_DOC_ID} accountName="Preview user" startEditing={startEditing} />;
}
