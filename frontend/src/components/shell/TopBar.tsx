"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { guardNavigation, type CanLeave } from "./leave-guard";
import { WorkspaceSwitcher, type WorkspaceLink, type WorkspaceSummary } from "./WorkspaceSwitcher";

export interface TopBarProps {
  workspace: WorkspaceSummary;
  workspaces: WorkspaceLink[];
  /** Where you are, in muted text: usually the open doc's title. */
  location?: ReactNode;
  /** Where New doc goes. Wins over onNewDoc when both are given. */
  newDocHref?: string;
  /**
   * Runs when New doc is pressed and there's no href: creating a doc is a POST,
   * which a prefetching link must never do. Without either, New doc is disabled.
   */
  onNewDoc?: () => void;
  /** True while onNewDoc's work runs: New doc shows "Creating doc…" and can't be pressed again. */
  newDocPending?: boolean;
  /** Actions for the current context, at the end of the bar. */
  actions?: ReactNode;
  /**
   * Asked before the switcher or New doc leaves the page; false stays. For the
   * button it's asked before onNewDoc, so refusing creates nothing.
   */
  canLeave?: CanLeave;
  className?: string;
}

/**
 * The always-visible top bar (DESIGN.md, Top bar): workspace switcher, New doc,
 * the current location, then the context's actions. It wraps on narrow screens.
 */
export function TopBar({
  workspace,
  workspaces,
  location,
  newDocHref,
  onNewDoc,
  newDocPending = false,
  actions,
  canLeave,
  className,
}: TopBarProps) {
  const newDocContent = (
    <>
      <Plus aria-hidden="true" />
      {newDocPending ? "Creating doc…" : "New doc"}
    </>
  );

  return (
    <header
      className={cn(
        "flex flex-wrap items-center gap-2.5 border-b border-line-subtle px-4 py-3 sm:px-6",
        className,
      )}
    >
      <WorkspaceSwitcher current={workspace} workspaces={workspaces} canLeave={canLeave} />
      {newDocHref ? (
        <Button asChild variant="secondary">
          <Link href={newDocHref} onNavigate={guardNavigation(canLeave)}>
            {newDocContent}
          </Link>
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          disabled={!onNewDoc || newDocPending}
          onClick={() => {
            if (canLeave?.() ?? true) onNewDoc?.();
          }}
        >
          {newDocContent}
        </Button>
      )}
      <div className="min-w-0 flex-1 truncate pl-2 text-[13px] text-muted">{location}</div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
