"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { SignOutButton } from "@/components/auth/SignOutButton";

import { AccountButton } from "./AccountButton";
import { guardNavigation, type CanLeave } from "./leave-guard";

/** A disclosure with ordinary tab stops rather than an application-style menu. */
export function AccountMenu({
  name,
  canLeave,
  onSignOutPendingChange,
}: {
  name?: string;
  canLeave?: CanLeave;
  onSignOutPendingChange?: (pending: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      onBlur={({ relatedTarget }) => {
        if (relatedTarget && !root.current?.contains(relatedTarget)) setOpen(false);
      }}
    >
      <AccountButton
        ref={trigger}
        name={name}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      />
      <div
        id={panelId}
        hidden={!open}
        className="absolute bottom-full left-0 z-20 mb-2 w-48 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-surface-3 p-1"
      >
        <Link
          href="/settings"
          onNavigate={guardNavigation(canLeave)}
          className="flex min-h-11 items-center rounded-lg px-3 text-sm text-fg hover:bg-surface-4"
        >
          Settings
        </Link>
        <SignOutButton canLeave={canLeave} onPendingChange={onSignOutPendingChange} />
      </div>
    </div>
  );
}
