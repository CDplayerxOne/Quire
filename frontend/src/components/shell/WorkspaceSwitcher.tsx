"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FocusEvent } from "react";

import { cn } from "@/lib/utils";

import type { CanLeave } from "./leave-guard";

export interface WorkspaceSummary {
  id: string;
  name: string;
}

export interface WorkspaceLink extends WorkspaceSummary {
  href: string;
}

export interface WorkspaceSwitcherProps {
  current: WorkspaceSummary;
  workspaces: WorkspaceLink[];
  /** Asked before a workspace link navigates; false stays on the page. */
  canLeave?: CanLeave;
}

/**
 * The workspace name and chevron at the start of the top bar (DESIGN.md, Top bar).
 * A disclosure: the button shows or hides a list of plain links, so it needs no
 * menu roles or roving focus.
 */
export function WorkspaceSwitcher({ current, workspaces, canLeave }: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsidePress(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    // On the document, not the switcher: Safari and Firefox on macOS leave focus on
    // the page body after a click on the button, and Escape must still close it.
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  function onBlur(event: FocusEvent) {
    // Tabbing past the last workspace closes the list rather than leaving it open behind.
    const next = event.relatedTarget as Node | null;
    if (next && !rootRef.current?.contains(next)) setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative" onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="flex h-[34px] items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-fg transition-colors hover:bg-surface-3 max-sm:min-h-11 pointer-coarse:min-h-11"
      >
        {current.name}
        <ChevronDown aria-hidden="true" className="size-3.5 text-muted" strokeWidth={1.6} />
      </button>
      <ul
        id={listId}
        hidden={!open}
        className={cn(
          "absolute top-full left-0 z-20 mt-1 w-64 max-w-[calc(100vw-5rem)] rounded-xl border border-line bg-surface-3 p-1",
        )}
      >
        {workspaces.map((workspace) => {
          const isCurrent = workspace.id === current.id;
          return (
            <li key={workspace.id}>
              <Link
                href={workspace.href}
                aria-current={isCurrent ? "true" : undefined}
                onNavigate={(event) => {
                  if (canLeave && !canLeave()) {
                    event.preventDefault();
                    return;
                  }
                  setOpen(false);
                }}
                className={cn(
                  "flex min-h-11 items-center rounded-lg px-3 text-sm transition-colors hover:bg-surface-4",
                  isCurrent ? "bg-accent-surface text-fg" : "text-body",
                )}
              >
                <span className="truncate">{workspace.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
