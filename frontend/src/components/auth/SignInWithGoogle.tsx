"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

const ERROR_MESSAGE = "Couldn't sign in with Google. Try again.";
// Better Auth sends this when the email belongs to an account it won't join to
// Google, because that account's email isn't verified (a password account).
const NOT_LINKED_MESSAGE =
  "There's already a Quire account with that email. Sign in with your username or email and password instead.";

function messageForCallbackError(error: string | undefined): string | null {
  if (error === undefined) return null;
  return error === "account_not_linked" ? NOT_LINKED_MESSAGE : ERROR_MESSAGE;
}

interface SignInWithGoogleProps {
  /** Where to go after, already checked with safeCallbackURL. */
  callbackURL: string;
  /** Where Better Auth sends the browser back to when Google sign-in fails. */
  errorCallbackURL: string;
  /** The `error` Better Auth put in the query string on the way back, if any. */
  callbackError?: string;
}

/** Starts Google sign-in, and explains a failure. */
export function SignInWithGoogle({
  callbackURL,
  errorCallbackURL,
  callbackError,
}: SignInWithGoogleProps) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(messageForCallbackError(callbackError));

  async function signIn() {
    setPending(true);
    setMessage(null);
    try {
      // On success the client sends the browser to Google, so pending stays on.
      const { error } = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL,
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
