import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Stacks · Quire" };

// A placeholder so the rail's Stacks button goes somewhere until uploads land.
export default async function StacksPage() {
  await requireSession("/stacks");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-ground px-6 py-12">
      <div className="flex w-full max-w-sm flex-col items-start gap-6">
        <h1 className="text-3xl font-semibold tracking-[-0.02em] text-fg">Stacks</h1>
        <p className="text-body">Stacks is where your sources will live. It isn&apos;t built yet.</p>
        <Link href="/docs" className={buttonVariants({ variant: "secondary", size: "lg" })}>
          Back to docs
        </Link>
      </div>
    </main>
  );
}
