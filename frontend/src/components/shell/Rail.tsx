"use client";

import { Archive, FileText, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Logo } from "@/components/brand/Logo";
import { cn } from "@/lib/utils";

import { guardNavigation, type CanLeave } from "./leave-guard";

export type RailPlace = "docs" | "stacks";

export interface RailProps {
  /** The place the current page belongs to, or null when it's neither. */
  active: RailPlace | null;
  docsHref: string;
  stacksHref: string;
  /** Usually an AccountButton. */
  account?: ReactNode;
  /** Asked before Docs or Stacks navigates; false stays on the page. */
  canLeave?: CanLeave;
  className?: string;
}

const PLACES: { place: RailPlace; label: string; icon: LucideIcon }[] = [
  { place: "docs", label: "Docs", icon: FileText },
  { place: "stacks", label: "Stacks", icon: Archive },
];

/**
 * The 64px workspace rail (DESIGN.md, Rail): logo at the top, Docs and Stacks
 * centred vertically, the account at the bottom. Which place is active comes in
 * as a prop so the rail stays free of routing hooks.
 */
export function Rail({ active, docsHref, stacksHref, account, canLeave, className }: RailProps) {
  const hrefs: Record<RailPlace, string> = { docs: docsHref, stacks: stacksHref };

  return (
    <nav
      aria-label="Workspace"
      className={cn(
        "grid h-full w-16 grid-rows-[auto_1fr_auto] justify-items-center border-r border-line-subtle bg-ground py-[18px]",
        className,
      )}
    >
      <Logo size={30} />
      <ul className="flex flex-col justify-center gap-2">
        {PLACES.map(({ place, label, icon: Icon }) => {
          const isActive = active === place;
          return (
            <li key={place}>
              <Link
                href={hrefs[place]}
                aria-label={label}
                aria-current={isActive ? "page" : undefined}
                onNavigate={guardNavigation(canLeave)}
                className={cn(
                  "flex size-11 items-center justify-center rounded-full transition-colors",
                  isActive ? "bg-surface-4 text-fg" : "text-muted hover:text-fg",
                )}
              >
                <Icon aria-hidden="true" className="size-5" strokeWidth={1.6} />
              </Link>
            </li>
          );
        })}
      </ul>
      <div>{account}</div>
    </nav>
  );
}
