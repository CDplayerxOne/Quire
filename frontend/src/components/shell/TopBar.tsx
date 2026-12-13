import { Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { WorkspaceSwitcher, type WorkspaceLink, type WorkspaceSummary } from "./WorkspaceSwitcher";

export interface TopBarProps {
  workspace: WorkspaceSummary;
  workspaces: WorkspaceLink[];
  /** Where you are, in muted text: usually the open doc's title. */
  location?: ReactNode;
  /** Where New doc goes. Without one, New doc shows but is disabled. */
  newDocHref?: string;
  /** Actions for the current context, at the end of the bar. */
  actions?: ReactNode;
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
  actions,
  className,
}: TopBarProps) {
  const newDocContent = (
    <>
      <Plus aria-hidden="true" />
      New doc
    </>
  );

  return (
    <header
      className={cn(
        "flex flex-wrap items-center gap-2.5 border-b border-line-subtle px-4 py-3 sm:px-6",
        className,
      )}
    >
      <WorkspaceSwitcher current={workspace} workspaces={workspaces} />
      {newDocHref ? (
        <Button asChild variant="secondary">
          <Link href={newDocHref}>{newDocContent}</Link>
        </Button>
      ) : (
        <Button variant="secondary" disabled>
          {newDocContent}
        </Button>
      )}
      <div className="min-w-0 flex-1 truncate pl-2 text-[13px] text-muted">{location}</div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
