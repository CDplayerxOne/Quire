"use client";

import { useId, useMemo, type ReactNode } from "react";

import { ReadBlock } from "@/components/docs/DocBlocks";
import type { Block } from "@/components/docs/docs-api";
import { Markdown } from "@/components/docs/Markdown";
import { Button } from "@/components/ui/button";

import { editDiff } from "./change-diff";
import { changeKindLabel, type ProposedChange } from "./compose-api";

export type Decision = "accept" | "reject";

/** The card's element id, so the panel's summary rows and focus moves can find it. */
export function changeCardId(changeId: string): string {
  return `compose-change-${changeId}`;
}

export const NO_LONGER_FITS = "This change no longer fits the doc.";

export interface ChangeCardProps {
  change: ProposedChange;
  /** The block the change applies to, if the doc still has it (inserts: the block it follows). */
  block: Block | undefined;
  /** While any decision is being sent: one at a time, as each accept needs the new revision. */
  disabled: boolean;
  /** The server's word that this change no longer fits; the card then offers Reject only. */
  error: string | null;
  onDecide: (decision: Decision) => void;
}

const DELETED = "bg-deleted-surface text-deleted line-through decoration-deleted-line";
const INSERTED = "bg-inserted-surface text-inserted no-underline";

function Removed({ children }: { children: ReactNode }) {
  return (
    <del className={DELETED}>
      <span className="sr-only">Removed: </span>
      {children}
    </del>
  );
}

function Added({ children }: { children: ReactNode }) {
  return (
    <ins className={INSERTED}>
      <span className="sr-only">Added: </span>
      {children}
    </ins>
  );
}

/** What the card shows of the change, and whether it can still be accepted. */
function body(change: ProposedChange, block: Block | undefined): { fits: boolean; view: ReactNode } {
  // Source text, model text included, is always shown as text: never as HTML.
  const source = "whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.6] text-body";
  switch (change.kind) {
    case "edit_text": {
      if (block?.type !== "text") return { fits: false, view: null };
      const diff = editDiff(block.markdown, change.change.anchor, change.change.markdown);
      if (!diff.fits) return { fits: false, view: null };
      return {
        fits: true,
        view: (
          <p className={source}>
            {diff.before}
            {diff.removed && <Removed>{diff.removed}</Removed>}
            {diff.added && <Added>{diff.added}</Added>}
            {diff.after}
          </p>
        ),
      };
    }
    case "insert_block":
      // After a block the doc no longer has: the server refuses it on accept.
      if (change.change.after_block_id !== null && !block) return { fits: false, view: null };
      return {
        fits: true,
        view: (
          <div className="rounded-lg bg-inserted-surface px-4 py-3">
            <Markdown>{change.change.block.markdown}</Markdown>
          </div>
        ),
      };
    case "delete_block": {
      if (!block) return { fits: false, view: null };
      if (block.type === "text") {
        return {
          fits: true,
          view: (
            <p className={source}>
              <Removed>{block.markdown}</Removed>
            </p>
          ),
        };
      }
      return {
        fits: true,
        view: (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-deleted">Removes this {block.type}.</p>
            <div className="opacity-50">
              <ReadBlock block={block} />
            </div>
          </div>
        ),
      };
    }
  }
}

/**
 * One proposed change in the doc, below the block it affects (DESIGN.md,
 * Diffs). Nothing reaches the doc until it's accepted here (SPEC §3).
 */
export function ChangeCard({ change, block, disabled, error, onDecide }: ChangeCardProps) {
  const headerId = useId();
  const reasonId = useId();
  const number = change.position + 1;
  // The doc re-renders on every progress event; a long block's diff needn't.
  const { fits, view } = useMemo(() => body(change, block), [change, block]);
  const canAccept = fits && error === null;

  return (
    <div
      id={changeCardId(change.id)}
      role="group"
      aria-labelledby={headerId}
      // Focus can land on the card after a refusal; then it says why.
      aria-describedby={canAccept ? undefined : reasonId}
      tabIndex={-1}
      className="flex scroll-mt-6 flex-col gap-3 rounded-xl px-5 py-4 outline-[1.5px] outline-inserted-line outline-solid"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p id={headerId} className="flex-1 text-xs font-semibold text-inserted">
          Change {number}: {changeKindLabel(change.kind)}
        </p>
        <Button
          type="button"
          variant="secondary"
          aria-label={`Reject change ${number}`}
          disabled={disabled}
          onClick={() => onDecide("reject")}
        >
          Reject
        </Button>
        {canAccept && (
          <Button
            type="button"
            aria-label={`Accept change ${number}`}
            disabled={disabled}
            onClick={() => onDecide("accept")}
          >
            Accept
          </Button>
        )}
      </div>
      {canAccept ? view : (
        <p id={reasonId} className="text-sm text-body">
          {error ?? NO_LONGER_FITS}
        </p>
      )}
    </div>
  );
}
