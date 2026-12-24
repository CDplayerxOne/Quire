import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BuildScreen } from "@/components/docs/BuildScreen";

export const metadata: Metadata = {
  title: "New doc preview · Quire",
  robots: { index: false },
};

/**
 * A development-only build screen with no sign-in, so end-to-end tests can
 * open it with the API mocked at /api/backend. It 404s in production builds.
 */
export default function BuildPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BuildScreen workspaceId="w1" accountName="Preview user" />;
}
