import type { BlockSource } from "@/components/docs/docs-api";
import {
  passageHref,
  splitAtPassage,
  type ChunkRead,
  type SourceRead,
} from "@/components/stacks/stacks-api";

import type { CitationRef } from "./citations";

/*
 * What Lens shows for one text block, worked out from the chunks the block
 * records and each source as Stacks has it now (DESIGN.md, Lens marks). A
 * recorded chunk is current while its source still has a chunk with the same
 * content hash: the same id if it's there, else any chunk, since re-chunking
 * can give unchanged text a new id.
 */

/** A source as Lens could load it: the source, gone (404), or couldn't tell. */
export type SourceLookup = SourceRead | "removed" | "unknown";

export interface StaleInfo {
  /** Changed: the source no longer has some chunk's text. Removed: the source is gone. */
  reason: "changed" | "removed";
  /** The source page with the changed passage asked for, or null when there's nothing to open. */
  href: string | null;
  /** Sources missing some of the block's chunks, in the block's order; empty when only removed. */
  changed: { id: string; title: string }[];
}

export interface BlockLens {
  /** One per source still holding some of the block's chunks, in the block's order. */
  citations: CitationRef[];
  stale: StaleInfo | null;
  /** Some source couldn't be loaded or checked, so the marks may be incomplete. */
  unchecked: boolean;
}

/** How long a citation's excerpt may be, in code points. */
export const EXCERPT_LIMIT = 600;

function excerptOf(source: SourceRead, chunk: ChunkRead): string {
  const [, passage] = splitAtPassage(source.text, chunk);
  const points = Array.from(passage);
  return points.length > EXCERPT_LIMIT ? `${points.slice(0, EXCERPT_LIMIT).join("")}…` : passage;
}

/** The chunk holding this recorded chunk's text now, if the source still has it. */
function currentChunk(chunks: readonly ChunkRead[], recorded: BlockSource): ChunkRead | undefined {
  const same = chunks.find((c) => c.id === recorded.chunk_id);
  if (same?.content_hash === recorded.content_hash) return same;
  return chunks.find((c) => c.content_hash === recorded.content_hash);
}

/**
 * Lens for one block. A source missing from `sourcesById` is still loading
 * and adds nothing yet.
 */
export function lensForBlock(
  sources: readonly BlockSource[],
  sourcesById: ReadonlyMap<string, SourceLookup>,
): BlockLens {
  const order: string[] = [];
  const bySource = new Map<string, BlockSource[]>();
  for (const recorded of sources) {
    if (!bySource.has(recorded.source_id)) {
      order.push(recorded.source_id);
      bySource.set(recorded.source_id, []);
    }
    bySource.get(recorded.source_id)!.push(recorded);
  }

  const citations: CitationRef[] = [];
  let firstGone: string | null = null;
  const changedSources: StaleInfo["changed"] = [];
  let removed = false;
  let unchecked = false;

  for (const sourceId of order) {
    const found = sourcesById.get(sourceId);
    if (found === undefined) continue;
    if (found === "removed") {
      removed = true;
      continue;
    }
    if (found === "unknown" || !found.chunks) {
      unchecked = true;
      continue;
    }

    const current = new Map<string, ChunkRead>();
    const gone: string[] = [];
    for (const recorded of bySource.get(sourceId)!) {
      const chunk = currentChunk(found.chunks, recorded);
      if (chunk) current.set(chunk.id, chunk);
      else gone.push(recorded.chunk_id);
    }

    if (gone.length > 0) {
      firstGone ??= passageHref(sourceId, gone);
      changedSources.push({ id: sourceId, title: found.title });
    }
    if (current.size > 0) {
      const chunks = [...current.values()].sort((a, b) => a.position - b.position);
      citations.push({
        source_id: sourceId,
        source_title: found.title,
        chunk_ids: chunks.map((c) => c.id),
        excerpt: excerptOf(found, chunks[0]),
      });
    }
  }

  // A changed source can be opened to see what changed; a removed one can't.
  let stale: StaleInfo | null = null;
  if (changedSources.length > 0) stale = { reason: "changed", href: firstGone, changed: changedSources };
  else if (removed) stale = { reason: "removed", href: null, changed: [] };
  return { citations, stale, unchecked };
}
