"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

const ERROR_MESSAGE = "Couldn't sign out. Try again.";

/** Ends the session, then re-renders the page's server components as signed out. */
export function SignOutButton({
  canLeave,
  onPendingChange,
}: {
  canLeave?: () => boolean;
  onPendingChange?: (pending: boolean) => void;
} = {}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    if (inFlight.current || (canLeave && !canLeave())) return;
    inFlight.current = true;
    onPendingChange?.(true);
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
    inFlight.current = false;
    onPendingChange?.(false);
    setPending(false);
    setFailed(true);
  }

  return (
    <div className="flex flex-col gap-3">
      <Button
        variant="secondary"
        size="lg"
        aria-disabled={pending}
        aria-busy={pending}
        onClick={signOut}
      >
        {pending ? "Signing out…" : "Sign out"}
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-body">
          {ERROR_MESSAGE}
        </p>
      )}
    </div>
  );
}
