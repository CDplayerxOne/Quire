"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

const ERROR_MESSAGE = "Couldn't sign out. Try again.";

/** Ends the session, then re-renders the page's server components as signed out. */
export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const { error } = await authClient.signOut();
      if (!error) {
        router.refresh();
        return;
      }
    } catch {
      // A network failure is reported the same way as a refused request.
    }
    setPending(false);
    setFailed(true);
  }

  return (
    <div className="flex flex-col gap-3">
      <Button variant="secondary" size="lg" disabled={pending} onClick={signOut}>
        Sign out
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-body">
          {ERROR_MESSAGE}
        </p>
      )}
    </div>
  );
}
