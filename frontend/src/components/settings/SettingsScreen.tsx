import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";

import { ApiKeySettings } from "./ApiKeySettings";

/**
 * The settings column. It sits outside the app shell: the Claude key belongs to
 * the person, not to a workspace.
 */
export function SettingsScreen() {
  return (
    <main className="min-h-dvh bg-ground px-6 py-10 sm:py-16">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-10">
        <div className="flex flex-col items-start gap-6">
          <Link
            href="/"
            className={buttonVariants({ variant: "ghost", size: "lg", className: "-ml-3 px-3" })}
          >
            <ArrowLeft aria-hidden="true" />
            Back
          </Link>
          <h1 className="text-3xl font-semibold tracking-[-0.02em] text-fg font-stretch-88%">
            Settings
          </h1>
        </div>
        <ApiKeySettings />
      </div>
    </main>
  );
}
