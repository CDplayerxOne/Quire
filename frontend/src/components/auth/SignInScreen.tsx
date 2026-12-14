import Link from "next/link";
import { Suspense } from "react";

import { Logo } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";

import { PasswordSignInForm } from "./PasswordSignInForm";
import { PasswordSignUpForm } from "./PasswordSignUpForm";
import { SignInWithGoogle } from "./SignInWithGoogle";

export type SignInMode = "sign-in" | "sign-up";

/** The sign-in page's address for a mode, keeping where to go after. */
function hrefFor(mode: SignInMode, callbackURL: string) {
  const query = new URLSearchParams();
  if (mode === "sign-up") query.set("mode", "sign-up");
  if (callbackURL !== "/") query.set("callbackURL", callbackURL);
  const search = query.toString();
  return search ? `/sign-in?${search}` : "/sign-in";
}

// Inline, but 44px tall on phones and touch screens like every other target.
const linkClass =
  "inline-flex items-center font-medium text-fg underline underline-offset-4 hover:text-body max-sm:min-h-11 pointer-coarse:min-h-11";

interface SignInScreenProps {
  mode: SignInMode;
  /** Where to go after, already checked with safeCallbackURL. */
  callbackURL: string;
}

/**
 * The sign-in page: the logo lockup (DESIGN.md, Logo), a heading, Google, then
 * a username-or-email and password form. `mode` switches to creating an account.
 */
export function SignInScreen({ mode, callbackURL }: SignInScreenProps) {
  const signingUp = mode === "sign-up";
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
            {signingUp ? "Create your Quire account" : "Sign in to Quire"}
          </h1>
          <p className="text-sm text-muted">
            {signingUp
              ? "Continue with Google, or choose a username and password."
              : "Continue with Google, or use your username or email and password."}
          </p>
        </div>
        <div className="flex flex-col gap-6">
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
          <div className="flex items-center gap-3 text-sm text-muted">
            <span aria-hidden="true" className="h-px flex-1 bg-line" />
            <span>or</span>
            <span aria-hidden="true" className="h-px flex-1 bg-line" />
          </div>
          {signingUp ? (
            <PasswordSignUpForm callbackURL={callbackURL} />
          ) : (
            <PasswordSignInForm callbackURL={callbackURL} />
          )}
        </div>
        <p className="text-sm text-muted">
          {signingUp ? (
            <>
              Already have an account?{" "}
              <Link href={hrefFor("sign-in", callbackURL)} className={linkClass}>
                Sign in
              </Link>
            </>
          ) : (
            <>
              New to Quire?{" "}
              <Link href={hrefFor("sign-up", callbackURL)} className={linkClass}>
                Create an account
              </Link>
            </>
          )}
        </p>
      </div>
    </main>
  );
}
