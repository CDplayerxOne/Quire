import { MAX_PICKED_SOURCES } from "@/components/compose/SourcePicker";
import type { TextBlock } from "@/components/docs/docs-api";

import type { StaleInfo } from "./block-sources";

/** How much of a block's text the prompt quotes, in code points. */
const OPENING_LIMIT = 80;

/** What Compose opens with for a stale block (DESIGN.md, Lens marks). */
export interface ProposedUpdate {
  prompt: string;
  sourceIds: string[];
}

/** The block's first words, so Compose can find it. */
function openingOf(markdown: string): string {
  const points = Array.from(markdown.replace(/\s+/g, " ").trim());
  return points.length > OPENING_LIMIT
    ? `${points.slice(0, OPENING_LIMIT).join("")}…`
    : points.join("");
}

/**
 * A prompt to bring a stale block in line with its sources, and the sources
 * to pick: the ones that changed. A block whose source was removed has
 * nothing to pick, so the prompt offers to remove it too.
 */
export function proposeUpdate(block: TextBlock, stale: StaleInfo): ProposedUpdate {
  const opening = openingOf(block.markdown);
  if (stale.changed.length === 0) {
    return {
      prompt: `The block that starts “${opening}” came from a source that was removed from Stacks. Update it from what's still in Stacks, or remove it.`,
      sourceIds: [],
    };
  }
  const target =
    stale.changed.length === 1
      ? `“${stale.changed[0].title}” as it is now`
      : "its sources as they are now";
  return {
    prompt: `Update the block that starts “${opening}” so it matches ${target}.`,
    sourceIds: stale.changed.slice(0, MAX_PICKED_SOURCES).map((s) => s.id),
  };
}
