import { Suspense } from "react";

import { Logo } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";

import { SignInWithGoogle } from "./SignInWithGoogle";

/** The sign-in page: the logo lockup (DESIGN.md, Logo), a heading and Google sign-in. */
export function SignInScreen() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-ground px-6 py-12">
      <div className="flex w-full max-w-sm flex-col gap-8">
        <div className="flex items-center gap-2">
          <Logo size={32} />
          <span
            aria-hidden="true"
            className="text-2xl font-semibold tracking-[-0.03em] text-fg font-stretch-85%"
          >
            quire
          </span>
        </div>
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-semibold tracking-[-0.02em] text-fg">
            Sign in to Quire
          </h1>
          <p className="text-sm text-muted">Use your Google account to continue.</p>
        </div>
        {/* The button reads the query string, so it renders on the client. */}
        <Suspense
          fallback={
            <Button size="lg" className="w-full" disabled>
              Continue with Google
            </Button>
          }
        >
          <SignInWithGoogle />
        </Suspense>
      </div>
    </main>
  );
}
