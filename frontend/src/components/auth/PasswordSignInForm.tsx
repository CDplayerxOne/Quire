"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

import { TOO_MANY_TRIES, type AuthError } from "./auth-errors";
import { TextField } from "./TextField";

const FAILED = "Couldn't sign in. Check your connection and try again.";

// Usernames can't contain "@", so an "@" means the person typed their email.
function isEmail(identifier: string) {
  return identifier.includes("@");
}

function messageFor(error: AuthError, byEmail: boolean): string {
  if (error.status === 429) return TOO_MANY_TRIES;
  // 401 is a wrong password or unknown user; 400 and 422 are a malformed email
  // or username, which can't match an account either. Say the same for all, so
  // the message doesn't reveal which accounts exist.
  if ([400, 401, 422].includes(error.status)) {
    const what = byEmail ? "email" : "username";
    return `That ${what} or password isn't right. Check them and try again.`;
  }
  return FAILED;
}

/** Signs in with a username or email and a password, then goes to `callbackURL`. */
export function PasswordSignInForm({ callbackURL }: { callbackURL: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const byEmail = isEmail(identifier);
    setPending(true);
    setMessage(null);
    try {
      const { error } = byEmail
        ? await authClient.signIn.email({ email: identifier, password })
        : await authClient.signIn.username({ username: identifier, password });
      if (!error) {
        // Pending stays on while the next page loads.
        router.replace(callbackURL);
        return;
      }
      setMessage(messageFor(error, byEmail));
    } catch {
      setMessage(FAILED);
    }
    setPending(false);
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={signIn}>
      <TextField
        label="Username or email"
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
        required
      />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      {message && (
        <p role="alert" className="text-sm text-body">
          {message}
        </p>
      )}
    </form>
  );
}
