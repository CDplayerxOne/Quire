import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";

import type { Doc } from "@/components/docs/docs-api";
import { getSource, sourceKey } from "@/components/stacks/stacks-api";
import { ApiError } from "@/lib/api";

import { lensForBlock, type BlockLens, type SourceLookup } from "./block-sources";

export interface LensView {
  /** Lens for each text block that records sources, by block id. */
  blocks: ReadonlyMap<string, BlockLens>;
  /** Some source is still loading. */
  checking: boolean;
  /** Some block in the doc records sources. */
  traced: boolean;
}

/** Every source the doc's text blocks name, once each, in the order they first appear. */
function sourceIdsOf(doc: Doc): string[] {
  const ids = new Set<string>();
  for (const block of doc.blocks) {
    if (block.type !== "text") continue;
    for (const s of block.sources ?? []) ids.add(s.source_id);
  }
  return [...ids];
}

/**
 * Loads the sources a doc's blocks came from, only while Lens is on, and works
 * out each block's marks. It shares the source page's cache, so opening a
 * passage from Lens and coming back doesn't load the source twice.
 */
export function useLens(doc: Doc, on: boolean): LensView {
  const ids = useMemo(() => sourceIdsOf(doc), [doc]);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: sourceKey(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getSource(id, signal),
      enabled: on,
    })),
  });

  const lookups = new Map<string, SourceLookup>();
  let checking = false;
  results.forEach((result, i) => {
    if (result.data) lookups.set(ids[i], result.data);
    else if (result.isError) {
      const gone = result.error instanceof ApiError && result.error.status === 404;
      lookups.set(ids[i], gone ? "removed" : "unknown");
    } else checking = true;
  });

  const blocks = new Map<string, BlockLens>();
  for (const block of doc.blocks) {
    if (block.type === "text" && block.sources?.length) {
      blocks.set(block.id, lensForBlock(block.sources, lookups));
    }
  }
  return { blocks, checking: on && checking, traced: blocks.size > 0 };
}
