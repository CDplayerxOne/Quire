"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

import { TOO_MANY_TRIES, type AuthError } from "./auth-errors";
import { TextField } from "./TextField";

const FAILED = "Couldn't create your account. Check your connection and try again.";
const USERNAME_RULES = "Use 3 to 30 letters, numbers, underscores or dots for your username.";

// Better Auth's error codes (core and the username plugin) mapped to what to do next.
const MESSAGES: Record<string, string> = {
  USERNAME_IS_ALREADY_TAKEN: "That username is taken. Try another.",
  USERNAME_TOO_SHORT: USERNAME_RULES,
  USERNAME_TOO_LONG: USERNAME_RULES,
  INVALID_USERNAME: USERNAME_RULES,
  PASSWORD_TOO_SHORT: "Use at least 8 characters for your password.",
  PASSWORD_TOO_LONG: "Use at most 128 characters for your password.",
  INVALID_EMAIL: "Enter an email address, like name@example.com.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    "There's already an account with that email. Sign in instead, or use another email.",
};

function messageFor(error: AuthError): string {
  if (error.status === 429) return TOO_MANY_TRIES;
  return (error.code && MESSAGES[error.code]) || FAILED;
}

/** Creates an account with a username, email and password, then goes to `callbackURL`. */
export function PasswordSignUpForm({ callbackURL }: { callbackURL: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function signUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setPending(true);
    setMessage(null);
    try {
      // Better Auth requires a name; the username stands in until there's a profile.
      const { error } = await authClient.signUp.email({
        username,
        name: username,
        email,
        password,
      });
      if (!error) {
        // Sign-up also signs in. Pending stays on while the next page loads.
        router.replace(callbackURL);
        return;
      }
      setMessage(messageFor(error));
    } catch {
      setMessage(FAILED);
    }
    setPending(false);
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={signUp}>
      <TextField
        label="Username"
        name="username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        hint="3 to 30 letters, numbers, underscores or dots."
        required
      />
      <TextField label="Email" name="email" type="email" autoComplete="email" required />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint="At least 8 characters."
        required
      />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
      {message && (
        <p role="alert" className="text-sm text-body">
          {message}
        </p>
      )}
    </form>
  );
}
