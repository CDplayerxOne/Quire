"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { safeCallbackURL } from "@/lib/safe-redirect";

const ERROR_MESSAGE = "Couldn't sign in with Google. Try again.";

/**
 * Starts Google sign-in. Reads `callbackURL` (where to go after) and `error`
 * (set by Better Auth when Google sends the user back with a failure).
 */
export function SignInWithGoogle() {
  const searchParams = useSearchParams();
  const callbackURL = safeCallbackURL(searchParams.get("callbackURL"));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(searchParams.has("error"));

  async function signIn() {
    setPending(true);
    setFailed(false);
    try {
      // On success the client sends the browser to Google, so pending stays on.
      const { error } = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL: `/sign-in?callbackURL=${encodeURIComponent(callbackURL)}`,
      });
      if (!error) return;
    } catch {
      // A network failure is reported the same way as a refused request.
    }
    setPending(false);
    setFailed(true);
  }

  return (
    <div className="flex flex-col gap-3">
      <Button size="lg" className="w-full" disabled={pending} onClick={signIn}>
        {pending ? "Redirecting to Google…" : "Continue with Google"}
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-body">
          {ERROR_MESSAGE}
        </p>
      )}
    </div>
  );
}
