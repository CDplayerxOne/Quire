import type { Doc, TextBlock } from "@/components/docs/docs-api";
import { ApiError, apiEventStream, apiFetch } from "@/lib/api";

/*
 * Compose sessions and the changes they propose, as the API serves them
 * (backend/app/schemas/compose.py). A proposed change never touches the doc
 * until the user accepts it (SPEC §3).
 *
 * `message`, `summary` and every markdown field are model text: show them as
 * text or through Markdown, never as HTML.
 */

export interface ComposeSession {
  id: string;
  doc_id: string;
  created_at: string;
  updated_at: string;
}

/** Where an edit applies: `quote` is `markdown.slice(start, end)` of the block (SPEC §10). */
export interface TextAnchor {
  block_id: string;
  start: number;
  end: number;
  quote: string;
  prefix: string;
  suffix: string;
}

export interface EditTextPayload {
  kind: "edit_text";
  anchor: TextAnchor;
  /** Replaces the anchored quote; empty removes it. */
  markdown: string;
}

export interface InsertBlockPayload {
  kind: "insert_block";
  /** null puts the block at the top. */
  after_block_id: string | null;
  block: TextBlock;
}

export interface DeleteBlockPayload {
  kind: "delete_block";
  block_id: string;
}

export type ChangePayload = EditTextPayload | InsertBlockPayload | DeleteBlockPayload;

export type ChangeStatus = "proposed" | "accepted" | "rejected";

interface ProposedChangeBase {
  id: string;
  session_id: string;
  doc_id: string;
  /** Its place in the session, from 0. */
  position: number;
  summary: string;
  prompt: string;
  status: ChangeStatus;
  /** The doc revision Compose read when it proposed this. */
  base_revision: number;
  created_at: string;
  decided_at: string | null;
}

/** A change, typed by its kind so `change` narrows with it. */
export type ProposedChange = ProposedChangeBase &
  (
    | { kind: "edit_text"; change: EditTextPayload }
    | { kind: "insert_block"; change: InsertBlockPayload }
    | { kind: "delete_block"; change: DeleteBlockPayload }
  );

export type ChangeKind = ProposedChange["kind"];

/** What one Compose prompt produced: the JSON route's 201 body and the stream's `done`. */
export interface ComposeResult {
  session: ComposeSession;
  /** Claude's note about what it proposed. */
  message: string;
  changes: ProposedChange[];
}

export interface ComposeRequest {
  prompt: string;
  source_ids: string[];
  /** Adds to an earlier session of the same doc. */
  session_id?: string | null;
}

/** How far a run has got, from the stream's `progress` events. */
export type ComposeProgress =
  { step: "reading" } | { step: "thinking" } | { step: "writing"; changes: number };

const segment = encodeURIComponent;

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function toProgress(value: unknown): ComposeProgress | null {
  if (!value || typeof value !== "object" || !("step" in value)) return null;
  if (value.step === "reading" || value.step === "thinking") return { step: value.step };
  if (
    value.step === "writing" &&
    "changes" in value &&
    typeof value.changes === "number" &&
    Number.isInteger(value.changes) &&
    value.changes >= 0
  ) {
    return { step: "writing", changes: value.changes };
  }
  return null;
}

function toDetail(value: unknown): string | null {
  return value && typeof value === "object" && "detail" in value && typeof value.detail === "string"
    ? value.detail
    : null;
}

/**
 * Runs one Compose prompt over the stream route (backend README, "Compose
 * API": Streaming), reporting progress as it goes. Resolves with the stored
 * result. Errors before the stream starts are ApiErrors with the route's
 * status and detail; an `error` event is ApiError(502) with its detail; a
 * stream that ends without `done` is ApiError(0). An abort is rethrown.
 */
export async function streamCompose(
  docId: string,
  request: ComposeRequest,
  options: { signal?: AbortSignal; onProgress?: (progress: ComposeProgress) => void } = {},
): Promise<ComposeResult> {
  const { signal, onProgress } = options;
  let result: ComposeResult | undefined;
  let failure: ApiError | undefined;

  await apiEventStream(`/docs/${segment(docId)}/compose/stream`, { json: request, signal }, (e) => {
    if (result || failure) return;
    if (e.event === "progress") {
      const progress = toProgress(parseJson(e.data));
      if (progress) onProgress?.(progress);
    } else if (e.event === "done") {
      const body = parseJson(e.data);
      if (body && typeof body === "object" && "session" in body && "changes" in body) {
        result = body as ComposeResult;
      } else {
        failure = new ApiError(502, null);
      }
    } else if (e.event === "error") {
      failure = new ApiError(502, toDetail(parseJson(e.data)));
    }
  });

  if (failure) throw failure;
  if (!result) throw new ApiError(0, null);
  return result;
}

const KIND_LABELS: Record<ChangeKind, string> = {
  edit_text: "edit text",
  insert_block: "new text block",
  delete_block: "remove block",
};

/** A change's kind as the interface names it, in lower case ("Change 1: edit text"). */
export function changeKindLabel(kind: ChangeKind): string {
  return KIND_LABELS[kind];
}

/** A session and every change it proposed, as `GET /compose/sessions/{id}` serves it. */
export interface ComposeSessionDetail {
  session: ComposeSession;
  changes: ProposedChange[];
}

/** What accepting a change returns: the doc with the change applied, and the change. */
export interface AcceptResult {
  doc: Doc;
  change: ProposedChange;
}

/**
 * Accepts a change on the doc `revision` the client last saw. Any other
 * revision is refused with 409 (the doc changed); so is a change that no
 * longer fits or was already decided.
 */
export function acceptChange(changeId: string, revision: number): Promise<AcceptResult> {
  return apiFetch<AcceptResult>(`/compose/changes/${segment(changeId)}/accept`, {
    method: "POST",
    json: { revision },
  });
}

/** Rejects a change. The doc is left as it is. */
export function rejectChange(changeId: string): Promise<ProposedChange> {
  return apiFetch<ProposedChange>(`/compose/changes/${segment(changeId)}/reject`, {
    method: "POST",
  });
}

export function getComposeSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ComposeSessionDetail> {
  return apiFetch<ComposeSessionDetail>(`/compose/sessions/${segment(sessionId)}`, { signal });
}
