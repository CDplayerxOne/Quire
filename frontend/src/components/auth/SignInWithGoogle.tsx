"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { safeCallbackURL } from "@/lib/safe-redirect";

const ERROR_MESSAGE = "Couldn't sign in with Google. Try again.";
// Better Auth sends this when the email belongs to an account it won't join to
// Google, because that account's email isn't verified (a password account).
const NOT_LINKED_MESSAGE =
  "There's already a Quire account with that email. Sign in with your username or email and password instead.";

function messageForCallbackError(error: string | null): string | null {
  if (error === null) return null;
  return error === "account_not_linked" ? NOT_LINKED_MESSAGE : ERROR_MESSAGE;
}

/**
 * Starts Google sign-in. Reads `callbackURL` (where to go after) and `error`
 * (set by Better Auth when Google sends the user back with a failure).
 */
export function SignInWithGoogle() {
  const searchParams = useSearchParams();
  const callbackURL = safeCallbackURL(searchParams.get("callbackURL"));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(messageForCallbackError(searchParams.get("error")));

  async function signIn() {
    setPending(true);
    setMessage(null);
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
    setMessage(ERROR_MESSAGE);
  }

  return (
    <div className="flex flex-col gap-3">
      <Button size="lg" className="w-full" disabled={pending} onClick={signIn}>
        {pending ? "Redirecting to Google…" : "Continue with Google"}
      </Button>
      {message && (
        <p role="alert" className="text-sm text-body">
          {message}
        </p>
      )}
    </div>
  );
}
