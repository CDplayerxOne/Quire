"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

import { TOO_MANY_TRIES, type AuthError } from "./auth-errors";
import { FieldError } from "./FieldError";
import { refocus } from "./refocus";
import { TextField } from "./TextField";

const FAILED = "Couldn't create your account. Check your connection and try again.";
const USERNAME_RULES = "Use 3 to 30 letters, numbers, underscores or dots for your username.";

type Field = "username" | "email" | "password";

// Better Auth's error codes (core and the username plugin): what to do next,
// and which field it's about.
const REFUSALS: Record<string, { message: string; field: Field }> = {
  USERNAME_IS_ALREADY_TAKEN: { message: "That username is taken. Try another.", field: "username" },
  USERNAME_TOO_SHORT: { message: USERNAME_RULES, field: "username" },
  USERNAME_TOO_LONG: { message: USERNAME_RULES, field: "username" },
  INVALID_USERNAME: { message: USERNAME_RULES, field: "username" },
  PASSWORD_TOO_SHORT: {
    message: "Use at least 8 characters for your password.",
    field: "password",
  },
  PASSWORD_TOO_LONG: {
    message: "Use at most 128 characters for your password.",
    field: "password",
  },
  INVALID_EMAIL: { message: "Enter an email address, like name@example.com.", field: "email" },
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: {
    message: "There's already an account with that email. Sign in instead, or use another email.",
    field: "email",
  },
};

interface Failure {
  message: string;
  /** The field to fix, if the refusal is about one. */
  field?: Field;
}

function failureFor(error: AuthError): Failure {
  if (error.status === 429) return { message: TOO_MANY_TRIES };
  return (error.code && REFUSALS[error.code]) || { message: FAILED };
}

/** Creates an account with a username, email and password, then goes to `callbackURL`. */
export function PasswordSignUpForm({ callbackURL }: { callbackURL: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const errorId = useId();
  const usernameField = useRef<HTMLInputElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);

  // The button was disabled while waiting, which drops focus. Once it's enabled
  // again, send focus to the field to fix, or back to the button. Focus moves even
  // if Enter left it on that field, so the message is read.
  useEffect(() => {
    if (!failure) return;
    const fields = { username: usernameField, email: emailField, password: passwordField };
    refocus((failure.field ? fields[failure.field] : submitButton).current);
  }, [failure]);

  async function signUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setPending(true);
    setFailure(null);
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
      setFailure(failureFor(error));
    } catch {
      setFailure({ message: FAILED });
    }
    setPending(false);
  }

  const errorIdFor = (field: Field) => (failure?.field === field ? errorId : undefined);
  const errorFor = (field: Field) =>
    failure?.field === field && <FieldError id={errorId}>{failure.message}</FieldError>;
  return (
    <form className="flex flex-col gap-4" onSubmit={signUp}>
      <TextField
        label="Username"
        name="username"
        ref={usernameField}
        errorId={errorIdFor("username")}
        error={errorFor("username")}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        hint="3 to 30 letters, numbers, underscores or dots."
        required
      />
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        ref={emailField}
        errorId={errorIdFor("email")}
        error={errorFor("email")}
        required
      />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        ref={passwordField}
        errorId={errorIdFor("password")}
        error={errorFor("password")}
        hint="At least 8 characters."
        required
      />
      <Button ref={submitButton} type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
      {failure && !failure.field && (
        <p role="alert" className="text-sm text-body">
          {failure.message}
        </p>
      )}
    </form>
  );
}
