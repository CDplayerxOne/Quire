import type { Metadata } from "next";

import { SettingsScreen } from "@/components/settings/SettingsScreen";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Settings · Quire",
};

export default async function SettingsPage() {
  await requireSession("/settings");
  return <SettingsScreen />;
}
