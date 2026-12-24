import { apiFetch } from "@/lib/api";

/*
 * One Stacks source as the API serves it (backend/app/schemas/stacks.py).
 * The index fields are optional: servers from before indexing don't send them,
 * and the screen then says nothing about indexing.
 */

export type IndexStatus = "pending" | "indexed" | "failed";

/**
 * One chunk of a source's text. `start` and `end` count code points (Python's
 * string indexes), not UTF-16 units. The id stays the same while the chunk's
 * text is unchanged; a changed chunk gets a new id.
 */
export interface ChunkRead {
  id: string;
  position: number;
  start: number;
  end: number;
  content_hash: string;
}

export interface SourceRead {
  id: string;
  /** The workspace's public id. */
  workspace_id: string;
  kind: string;
  title: string;
  text: string;
  chunk_count: number;
  created_at: string;
  updated_at: string;
  index_status?: IndexStatus;
  /** Why indexing failed, in words fit to show. */
  index_error?: string | null;
  indexed_at?: string | null;
  /** Optional, as the index fields are: older servers don't send chunks. */
  chunks?: ChunkRead[];
}

const segment = encodeURIComponent;

export const sourceKey = (sourceId: string) => ["stacks-source", sourceId] as const;

export function sourceHref(sourceId: string): string {
  return `/stacks/${segment(sourceId)}`;
}

const KIND_LABELS: Record<string, string> = { text: "Text", pdf: "PDF" };

/** A source kind as the interface names it; unknown kinds show as they are. */
export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function getSource(sourceId: string, signal?: AbortSignal): Promise<SourceRead> {
  return apiFetch<SourceRead>(`/stacks/${segment(sourceId)}`, { signal });
}

export function removeSource(sourceId: string): Promise<void> {
  return apiFetch<void>(`/stacks/${segment(sourceId)}`, { method: "DELETE" });
}

/** Asks the server to index the source again; it answers at once with "pending". */
export function indexSource(sourceId: string): Promise<SourceRead> {
  return apiFetch<SourceRead>(`/stacks/${segment(sourceId)}/index`, { method: "POST" });
}

/** A source in a workspace's list, without its text (StacksSourceSummary). */
export interface SourceSummary {
  id: string;
  title: string;
  kind: string;
  chunk_count: number;
}

/** The workspace's Stacks list: the same key StacksHome uses, so both share one cache. */
export const sourcesKey = (workspaceId: string) => ["stacks", workspaceId] as const;

export function listSources(workspaceId: string, signal?: AbortSignal): Promise<SourceSummary[]> {
  return apiFetch<SourceSummary[]>(`/workspaces/${segment(workspaceId)}/stacks`, { signal });
}

/** A citation names at most this many chunks; more would only make long links. */
const MAX_PASSAGE_CHUNKS = 20;

function uniqueChunkIds(ids: Iterable<string>): string[] {
  const kept = new Set<string>();
  for (const id of ids) {
    if (kept.size === MAX_PASSAGE_CHUNKS) break;
    if (id) kept.add(id);
  }
  return [...kept];
}

/** The source page with the cited chunks marked: `/stacks/<id>?chunks=<id1>,<id2>`. */
export function passageHref(sourceId: string, chunkIds: readonly string[]): string {
  const ids = uniqueChunkIds(chunkIds);
  if (ids.length === 0) return sourceHref(sourceId);
  return `${sourceHref(sourceId)}?chunks=${ids.map(segment).join(",")}`;
}

/** The chunk ids in a `chunks` search param (already decoded), as passageHref wrote them. */
export function chunkIdsFromParam(value: string | null): string[] {
  if (!value) return [];
  return uniqueChunkIds(value.split(",").map((id) => id.trim()));
}

export interface PassageRange {
  /** Code points into the source's text. */
  start: number;
  end: number;
  /** Some cited chunk isn't in the source any more: the passage changed since it was cited. */
  missing: boolean;
}

/** Where the cited chunks are in the source's text now, or null if none of them is. */
export function passageRange(source: SourceRead, chunkIds: readonly string[]): PassageRange | null {
  const wanted = new Set(chunkIds);
  const found = (source.chunks ?? []).filter((chunk) => wanted.has(chunk.id));
  if (found.length === 0) return null;
  return {
    start: Math.min(...found.map((chunk) => chunk.start)),
    end: Math.max(...found.map((chunk) => chunk.end)),
    missing: found.length < wanted.size,
  };
}

/** Splits text into before, passage and after, counting code points as the backend does. */
export function splitAtPassage(
  text: string,
  range: Pick<PassageRange, "start" | "end">,
): [string, string, string] {
  const points = Array.from(text);
  return [
    points.slice(0, range.start).join(""),
    points.slice(range.start, range.end).join(""),
    points.slice(range.end).join(""),
  ];
}
