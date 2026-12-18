import { notFound } from "next/navigation";
import { StacksHome } from "@/components/stacks/StacksHome";

export const metadata = { title: "Stacks preview · Quire", robots: { index: false } };

/** Development-only preview for browser tests with the API mocked. */
export default function StacksPreview() {
  if (process.env.NODE_ENV === "production") notFound();
  return <StacksHome accountName="Preview user" />;
}
