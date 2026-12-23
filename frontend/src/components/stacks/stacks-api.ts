import { apiFetch } from "@/lib/api";

/*
 * One Stacks source as the API serves it (backend/app/schemas/stacks.py).
 * The index fields are optional: servers from before indexing don't send them,
 * and the screen then says nothing about indexing.
 */

export type IndexStatus = "pending" | "indexed" | "failed";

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
