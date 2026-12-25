import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SourceScreen } from "@/components/stacks/SourceScreen";

export const metadata: Metadata = {
  title: "Source preview · Quire",
  robots: { index: false },
};

/** The source the preview opens. End-to-end tests mock the API for this id. */
const PREVIEW_SOURCE_ID = "s1";

/**
 * A development-only source screen with no sign-in, so end-to-end tests can
 * open it with the API mocked at /api/backend. It 404s in production builds.
 */
export default function SourcePreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SourceScreen sourceId={PREVIEW_SOURCE_ID} accountName="Preview user" />;
}
