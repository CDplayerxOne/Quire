"use client";

import { useState, type ReactNode } from "react";

import { AccountMenu } from "@/components/shell/AccountMenu";
import { AppShell } from "@/components/shell/AppShell";
import { confirmLeave } from "@/components/shell/leave-guard";
import { Rail } from "@/components/shell/Rail";
import { TopBar } from "@/components/shell/TopBar";

import { docsHref, stacksHref, type Workspace } from "./docs-api";

export interface WorkspaceFrameProps {
  active?: "docs" | "stacks";
  workspaces: Workspace[];
  /** The workspace the page belongs to; null when the person has none yet. */
  current: Workspace | null;
  accountName?: string;
  location?: ReactNode;
  actions?: ReactNode;
  onNewDoc?: () => void;
  newDocPending?: boolean;
  /** True while the page holds edits that leaving would drop: its links ask first. */
  unsavedChanges?: boolean;
  /** What leaving asks when there are unsaved changes; the doc's question by default. */
  leaveMessage?: string;
  children: ReactNode;
}

/**
 * The rail and top bar around every signed-in docs screen (DESIGN.md, Layout).
 * Switching workspace stays in the active section.
 */
export function WorkspaceFrame({
  active = "docs",
  workspaces,
  current,
  accountName,
  location,
  actions,
  onNewDoc,
  newDocPending,
  unsavedChanges = false,
  leaveMessage,
  children,
}: WorkspaceFrameProps) {
  const [signingOut, setSigningOut] = useState(false);
  // Every link and button in the frame that leaves the page asks through this.
  const canLeave = () => !signingOut && confirmLeave(unsavedChanges, leaveMessage);

  return (
    <AppShell
      contentInert={signingOut}
      rail={
        <Rail
          active={active}
          docsHref={current ? docsHref(current.id) : "/docs"}
          stacksHref={current ? stacksHref(current.id) : "/stacks"}
          account={
            <AccountMenu name={accountName} canLeave={canLeave} onSignOutPendingChange={setSigningOut} />
          }
          canLeave={canLeave}
        />
      }
      topBar={
        current ? (
          <TopBar
            workspace={current}
            workspaces={workspaces.map((w) => ({ ...w, href: active === "stacks" ? stacksHref(w.id) : docsHref(w.id) }))}
            location={location}
            actions={actions}
            onNewDoc={onNewDoc}
            newDocPending={newDocPending}
            canLeave={canLeave}
          />
        ) : (
          // No workspace to switch to or create in (none yet, or the list
          // didn't load): the bar keeps its place and the page's own actions.
          <header className="flex min-h-[57px] flex-wrap items-center gap-2.5 border-b border-line-subtle px-4 py-3 sm:px-6">
            <div className="min-w-0 flex-1 truncate text-[13px] text-muted">{location}</div>
            {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
          </header>
        )
      }
    >
      {children}
    </AppShell>
  );
}
