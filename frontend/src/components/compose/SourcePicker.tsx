"use client";

import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import Link from "next/link";

import { stacksHref } from "@/components/docs/docs-api";
import { kindLabel, listSources, sourcesKey } from "@/components/stacks/stacks-api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The most sources one prompt may use (backend: compose.MAX_SOURCES). */
export const MAX_PICKED_SOURCES = 20;

export interface SourcePickerProps {
  workspaceId: string;
  /** Picked source ids, in the order they were picked. */
  picked: string[];
  onChange: (ids: string[]) => void;
  /** The line under the chips that says who reads the picks. */
  hint?: string;
}

/**
 * Which Stacks sources Compose (or Ask) reads whole for the next prompt. It
 * also searches the rest of Stacks (SPEC §10, AI search scope). Each source is a toggle chip
 * (DESIGN.md, Compose panel).
 */
export function SourcePicker({
  workspaceId,
  picked,
  onChange,
  hint = "Compose reads the sources you pick and searches the rest of Stacks.",
}: SourcePickerProps) {
  const sources = useQuery({
    queryKey: sourcesKey(workspaceId),
    queryFn: ({ signal }) => listSources(workspaceId, signal),
  });

  if (sources.isPending) return <p className="text-[13px] text-muted">Loading sources…</p>;

  if (sources.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-body">
        <p>Couldn&apos;t load your Stacks.</p>
        <Button type="button" variant="secondary" onClick={() => void sources.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  if (!sources.data.length) {
    return (
      <p className="text-[13px] text-body">
        Nothing in Stacks yet.{" "}
        <Link
          href={stacksHref(workspaceId)}
          className="font-medium text-fg underline underline-offset-4"
        >
          Add sources in Stacks
        </Link>
      </p>
    );
  }

  const full = picked.length >= MAX_PICKED_SOURCES;

  function toggle(id: string) {
    if (picked.includes(id)) onChange(picked.filter((p) => p !== id));
    else if (!full) onChange([...picked, id]);
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Sources" className="flex flex-wrap gap-2">
        {sources.data.map((source) => {
          const on = picked.includes(source.id);
          return (
            <button
              key={source.id}
              type="button"
              aria-pressed={on}
              disabled={!on && full}
              onClick={() => toggle(source.id)}
              className={cn(
                "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-[10px] border px-2.5 py-1 text-left text-[13px] transition-colors disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 pointer-coarse:min-h-11",
                on
                  ? "border-accent bg-accent-surface text-fg"
                  : "border-line-strong bg-transparent text-body hover:bg-surface-3 hover:text-fg",
              )}
            >
              {on && <Check aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />}
              <span className="truncate">{source.title}</span>{" "}
              <span className="shrink-0 text-xs text-muted">{kindLabel(source.kind)}</span>
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted">
        {full ? "Pick up to 20 sources." : hint}
      </p>
    </div>
  );
}
