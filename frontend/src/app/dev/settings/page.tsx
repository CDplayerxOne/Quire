import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SettingsScreen } from "@/components/settings/SettingsScreen";

export const metadata: Metadata = {
  title: "Settings preview · Quire",
  robots: { index: false },
};

/**
 * A development-only preview of the settings screen without signing in, for the
 * end-to-end tests, which mock /api/backend. It 404s in production builds.
 */
export default function SettingsPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SettingsScreen />;
}
