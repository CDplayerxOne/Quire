"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

import { TOO_MANY_TRIES, type AuthError } from "./auth-errors";
import { FieldError } from "./FieldError";
import { refocus } from "./refocus";
import { TextField } from "./TextField";

const FAILED = "Couldn't sign in. Check your connection and try again.";

// Usernames can't contain "@", so an "@" means the person typed their email.
function isEmail(identifier: string) {
  return identifier.includes("@");
}

interface Failure {
  message: string;
  /** Whether the message is about what was typed, rather than the connection or a limit. */
  aboutFields: boolean;
}

function failureFor(error: AuthError, byEmail: boolean): Failure {
  if (error.status === 429) return { message: TOO_MANY_TRIES, aboutFields: false };
  // 401 is a wrong password or unknown user; 400 and 422 are a malformed email
  // or username, which can't match an account either. Say the same for all, so
  // the message doesn't reveal which accounts exist.
  if ([400, 401, 422].includes(error.status)) {
    const what = byEmail ? "email" : "username";
    return {
      message: `That ${what} or password isn't right. Check them and try again.`,
      aboutFields: true,
    };
  }
  return { message: FAILED, aboutFields: false };
}

/** Signs in with a username or email and a password, then goes to `callbackURL`. */
export function PasswordSignInForm({ callbackURL }: { callbackURL: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const errorId = useId();
  const passwordField = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);

  // The button was disabled while waiting, which drops focus. Once it's enabled
  // again, send focus where the person fixes things: the password, or the button.
  // Focus moves even if Enter left it on the password, so the message is read.
  useEffect(() => {
    if (failure) refocus((failure.aboutFields ? passwordField : submitButton).current);
  }, [failure]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const byEmail = isEmail(identifier);
    setPending(true);
    setFailure(null);
    try {
      const { error } = byEmail
        ? await authClient.signIn.email({ email: identifier, password })
        : await authClient.signIn.username({ username: identifier, password });
      if (!error) {
        // Pending stays on while the next page loads.
        router.replace(callbackURL);
        return;
      }
      setFailure(failureFor(error, byEmail));
    } catch {
      setFailure({ message: FAILED, aboutFields: false });
    }
    setPending(false);
  }

  const fieldErrorId = failure?.aboutFields ? errorId : undefined;
  return (
    <form className="flex flex-col gap-4" onSubmit={signIn}>
      <TextField
        label="Username or email"
        errorId={fieldErrorId}
        name="identifier"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
      />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        errorId={fieldErrorId}
        error={
          failure?.aboutFields && <FieldError id={errorId}>{failure.message}</FieldError>
        }
        ref={passwordField}
        required
      />
      <Button ref={submitButton} type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      {failure && !failure.aboutFields && (
        <p role="alert" className="text-sm text-body">
          {failure.message}
        </p>
      )}
    </form>
  );
}
