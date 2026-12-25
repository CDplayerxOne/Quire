import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";

/*
 * Workspaces and docs as the API serves them (backend/app/schemas/docs.py).
 * Blocks are sent back exactly as they came, with only a text block's markdown
 * changed: the API forbids extra fields and block ids must never change.
 */

export interface Workspace {
  /** The workspace's public id: the one in URLs and in a doc's workspace_id. */
  id: string;
  name: string;
}

// The legacy workspace route returns the whole table row, internal ids included.
interface WorkspaceRow {
  public_id: string;
  name: string;
}

/**
 * A Stacks chunk a text block came from (backend: BlockSource). The hash is
 * the chunk's text as it was when the block was written, so Lens can tell
 * whether the source still says the same thing.
 */
export interface BlockSource {
  chunk_id: string;
  source_id: string;
  content_hash: string;
}

export interface TextBlock {
  id: string;
  type: "text";
  markdown: string;
  /** Absent when the block isn't traced to Stacks. Kept as it came on save. */
  sources?: BlockSource[];
}

export interface ImageBlock {
  id: string;
  type: "image";
  src: string;
  alt: string;
}

export interface WidgetBlock {
  id: string;
  type: "widget";
  widget: string;
  props: Record<string, unknown>;
}

export type Block = TextBlock | ImageBlock | WidgetBlock;

/** A new block has no id yet: the API gives it one. */
export type NewBlock = Omit<TextBlock, "id"> | Omit<ImageBlock, "id"> | Omit<WidgetBlock, "id">;

export interface DocSummary {
  id: string;
  title: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface Doc extends DocSummary {
  workspace_id: string;
  blocks: Block[];
}

export interface DocUpdate {
  title: string;
  blocks: Block[];
  /** The revision this edit started from; the API refuses it if the doc moved on. */
  revision: number;
}

export const workspacesKey = ["workspaces"] as const;
export const docsKey = (workspaceId: string) => ["docs", workspaceId] as const;
export const docKey = (docId: string) => ["doc", docId] as const;

const segment = encodeURIComponent;

export function docsHref(workspaceId: string): string {
  return `/docs?workspace=${segment(workspaceId)}`;
}

export function stacksHref(workspaceId: string): string {
  return `/stacks?workspace=${segment(workspaceId)}`;
}

export function docHref(docId: string): string {
  return `/docs/${segment(docId)}`;
}

function toWorkspace(row: WorkspaceRow): Workspace {
  return { id: row.public_id, name: row.name };
}

export async function listWorkspaces(signal?: AbortSignal): Promise<Workspace[]> {
  const rows = await apiFetch<WorkspaceRow[]>("/workspaces", { signal });
  return rows.map(toWorkspace);
}

export async function createWorkspace(name: string): Promise<Workspace> {
  return toWorkspace(await apiFetch<WorkspaceRow>("/workspaces", { method: "POST", json: { name } }));
}

export function listDocs(workspaceId: string, signal?: AbortSignal): Promise<DocSummary[]> {
  return apiFetch<DocSummary[]>(`/workspaces/${segment(workspaceId)}/docs`, { signal });
}

export function createDoc(
  workspaceId: string,
  doc: { title: string; blocks: NewBlock[] },
): Promise<Doc> {
  return apiFetch<Doc>(`/workspaces/${segment(workspaceId)}/docs`, { method: "POST", json: doc });
}

export function getDoc(docId: string, signal?: AbortSignal): Promise<Doc> {
  return apiFetch<Doc>(`/docs/${segment(docId)}`, { signal });
}

export function updateDoc(docId: string, update: DocUpdate): Promise<Doc> {
  return apiFetch<Doc>(`/docs/${segment(docId)}`, { method: "PATCH", json: update });
}

/** The signed-in person's workspaces, shared by every screen in the frame. */
export function useWorkspaces() {
  return useQuery({ queryKey: workspacesKey, queryFn: ({ signal }) => listWorkspaces(signal) });
}
