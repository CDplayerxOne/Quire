import type { ComposeResult } from "@/components/compose/compose-api";
import type { CitationRef } from "@/components/lens/citations";
import { ApiError, apiEventStream, apiFetch } from "@/lib/api";

/*
 * Ask's stream route, as the backend serves it (backend README, "Ask API").
 * Ask is read-only and temporary: nothing it says is stored (SPEC §3).
 *
 * An answer is model text: show its segments and excerpts as text, never as
 * HTML.
 */

/** The text a thread is about: what the reader selected in one text block. */
export interface AskQuote {
  block_id: string;
  text: string;
}

/** An earlier question in the thread and the answer it got, as plain text. */
export interface AskTurn {
  question: string;
  answer: string;
}

export interface AskRequest {
  question: string;
  quote?: AskQuote | null;
  source_ids: string[];
  /** The thread's earlier turns, oldest first (at most 10). */
  history: AskTurn[];
}

/**
 * Where an answer's claim comes from: whole Stacks chunks of one source.
 * `start`/`end` are code points into the source's text when it was cited;
 * `excerpt` is the server's own copy of that text, cut short.
 */
export interface AskCitation extends CitationRef {
  start: number;
  end: number;
}

/** A run of answer text and the citations (indexes into `citations`) that back it. */
export interface AskSegment {
  text: string;
  citations: number[];
}

/** The stream's `done`: the whole answer. */
export interface AskAnswer {
  segments: AskSegment[];
  citations: AskCitation[];
  model: string;
}

/** How far an answer has got, from the stream's `progress` events. */
export type AskProgress = { step: "reading" | "thinking" | "writing" };

const segment = encodeURIComponent;

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toProgress(value: unknown): AskProgress | null {
  if (!isObject(value)) return null;
  const { step } = value;
  return step === "reading" || step === "thinking" || step === "writing" ? { step } : null;
}

function isCitation(value: unknown): value is AskCitation {
  return (
    isObject(value) &&
    typeof value.source_id === "string" &&
    typeof value.source_title === "string" &&
    Array.isArray(value.chunk_ids) &&
    value.chunk_ids.every((id) => typeof id === "string") &&
    typeof value.start === "number" &&
    typeof value.end === "number" &&
    typeof value.excerpt === "string"
  );
}

/** The answer, if `value` is one whose segments only point at citations it has. */
function toAnswer(value: unknown): AskAnswer | null {
  if (!isObject(value) || !Array.isArray(value.segments) || !Array.isArray(value.citations)) {
    return null;
  }
  if (typeof value.model !== "string" || !value.citations.every(isCitation)) return null;
  const count = value.citations.length;
  const segmentsOk = value.segments.every(
    (s: unknown) =>
      isObject(s) &&
      typeof s.text === "string" &&
      Array.isArray(s.citations) &&
      s.citations.every((i) => Number.isInteger(i) && i >= 0 && i < count),
  );
  return segmentsOk ? (value as unknown as AskAnswer) : null;
}

function toDetail(value: unknown): string | null {
  return isObject(value) && typeof value.detail === "string" ? value.detail : null;
}

/**
 * Asks one question over the stream route, reporting progress and the
 * answer's text as it arrives (for display only: the `done` answer replaces
 * it). Errors before the stream starts are ApiErrors with the route's status
 * and detail; an `error` event or a malformed `done` is ApiError(502); a
 * stream that ends without `done` is ApiError(0). An abort is rethrown, and
 * leaving stops the call on the server.
 */
export async function streamAsk(
  docId: string,
  request: AskRequest,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: AskProgress) => void;
    onText?: (delta: string) => void;
  } = {},
): Promise<AskAnswer> {
  const { signal, onProgress, onText } = options;
  let answer: AskAnswer | undefined;
  let failure: ApiError | undefined;

  await apiEventStream(`/docs/${segment(docId)}/ask/stream`, { json: request, signal }, (e) => {
    if (answer || failure) return;
    if (e.event === "progress") {
      const progress = toProgress(parseJson(e.data));
      if (progress) onProgress?.(progress);
    } else if (e.event === "text") {
      const body = parseJson(e.data);
      if (isObject(body) && typeof body.text === "string") onText?.(body.text);
    } else if (e.event === "done") {
      answer = toAnswer(parseJson(e.data)) ?? undefined;
      if (!answer) failure = new ApiError(502, null);
    } else if (e.event === "error") {
      failure = new ApiError(502, toDetail(parseJson(e.data)));
    }
  });

  if (failure) throw failure;
  if (!answer) throw new ApiError(0, null);
  return answer;
}

/** The answer as plain text, as history and Promote send it. */
export function answerText(answer: AskAnswer): string {
  return answer.segments.map((s) => s.text).join("");
}

/** The longest answer Promote takes, in code points (backend: PromoteRequest.answer). */
export const MAX_PROMOTE_ANSWER = 20_000;
/** The most citations, and chunk ids per citation, Promote takes (backend: PromoteRequest). */
const MAX_PROMOTE_CITATIONS = 50;
const MAX_PROMOTE_CHUNKS = 20;

/** Where a promoted answer's claims come from. */
export interface PromoteCitation {
  source_id: string;
  chunk_ids: string[];
}

/** `POST /docs/{id}/ask/promote`'s body (backend README, "Ask API": Promote). */
export interface PromoteRequest {
  /** The question, which becomes the proposed change's prompt. */
  question: string;
  answer: string;
  citations: PromoteCitation[];
  /** The quoted block the answer goes after; null puts it at the top. */
  after_block_id: string | null;
  model: string;
}

/** The body that promotes one finished answer from a thread about `quote`. */
export function promoteRequest(
  turn: { question: string; answer: AskAnswer },
  quote: AskQuote | null,
): PromoteRequest {
  return {
    question: turn.question,
    answer: answerText(turn.answer),
    citations: turn.answer.citations.slice(0, MAX_PROMOTE_CITATIONS).map((c) => ({
      source_id: c.source_id,
      chunk_ids: c.chunk_ids.slice(0, MAX_PROMOTE_CHUNKS),
    })),
    after_block_id: quote?.block_id ?? null,
    model: turn.answer.model,
  };
}

/**
 * Promotes an answer: the server proposes it as one new quote block in a new
 * Compose session, without calling Claude. Nothing changes in the doc until
 * that change is accepted (SPEC §3). A 409 means the quoted text is gone.
 */
export function promoteAnswer(
  docId: string,
  request: PromoteRequest,
  signal?: AbortSignal,
): Promise<ComposeResult> {
  return apiFetch<ComposeResult>(`/docs/${segment(docId)}/ask/promote`, {
    method: "POST",
    json: request,
    signal,
  });
}
