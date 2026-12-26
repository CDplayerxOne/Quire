import { ApiError, apiEventStream } from "@/lib/api";

import type { Doc } from "./docs-api";

/*
 * Building a new doc from a brief and picked sources, over the stream route
 * (backend README, "Docs API": Building a doc (stream)). The streamed sections
 * are a preview: the doc is stored only when the build finishes, and `done`
 * carries it as stored.
 *
 * Headings and markdown are model text: show them as text or through
 * Markdown, never as HTML.
 */

export interface BuildRequest {
  /** What the doc should be; 4,000 characters at most. */
  brief: string;
  /** Wins over the doc's own first heading when given. */
  title?: string;
  /** Which sources in Stacks the build may read, at most 20. */
  source_ids: string[];
}

/** How far a build has got, from the stream's `progress` events. */
export type BuildProgress = { step: "reading" } | { step: "thinking" } | { step: "writing" };

/** A section the build has begun. Index 0 with an empty heading is the intro. */
export interface BuildSectionStart {
  index: number;
  heading: string;
}

/** A finished section: its markdown includes its own `## ` heading line. */
export interface BuildSection extends BuildSectionStart {
  markdown: string;
}

export interface BuildCallbacks {
  signal?: AbortSignal;
  onProgress?: (progress: BuildProgress) => void;
  onTitle?: (title: string) => void;
  onSectionStart?: (section: BuildSectionStart) => void;
  onSection?: (section: BuildSection) => void;
}

const segment = encodeURIComponent;

/** The build screen for a workspace (src/app/docs/new). */
export function buildHref(workspaceId: string): string {
  return `/docs/new?workspace=${segment(workspaceId)}`;
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toProgress(value: unknown): BuildProgress | null {
  if (!isRecord(value)) return null;
  const { step } = value;
  return step === "reading" || step === "thinking" || step === "writing" ? { step } : null;
}

function toTitle(value: unknown): string | null {
  return isRecord(value) && typeof value.title === "string" ? value.title : null;
}

function toSectionStart(value: unknown): BuildSectionStart | null {
  if (!isRecord(value)) return null;
  const { index, heading } = value;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
  if (typeof heading !== "string") return null;
  return { index, heading };
}

function toSection(value: unknown): BuildSection | null {
  const start = toSectionStart(value);
  if (!start || !isRecord(value) || typeof value.markdown !== "string") return null;
  return { ...start, markdown: value.markdown };
}

function isDoc(value: unknown): value is Doc {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.workspace_id === "string" &&
    typeof value.title === "string" &&
    Array.isArray(value.blocks)
  );
}

function toDetail(value: unknown): string | null {
  return isRecord(value) && typeof value.detail === "string" ? value.detail : null;
}

/**
 * Builds a new doc in the workspace, reporting progress and each section as
 * it streams. Resolves with the stored doc. The same rules as streamCompose:
 * errors before the stream are ApiErrors with the route's status and detail;
 * an `error` event is ApiError(502) with its detail; a stream that ends
 * without `done` is ApiError(0). An abort is rethrown. Nothing reaches the
 * callbacks after `done` or `error`.
 */
export async function streamBuild(
  workspaceId: string,
  request: BuildRequest,
  options: BuildCallbacks = {},
): Promise<Doc> {
  const { signal, onProgress, onTitle, onSectionStart, onSection } = options;
  let doc: Doc | undefined;
  let failure: ApiError | undefined;

  await apiEventStream(
    `/workspaces/${segment(workspaceId)}/docs/build/stream`,
    { json: request, signal },
    (e) => {
      if (doc || failure) return;
      const body = parseJson(e.data);
      switch (e.event) {
        case "progress": {
          const progress = toProgress(body);
          if (progress) onProgress?.(progress);
          break;
        }
        case "title": {
          const title = toTitle(body);
          if (title !== null) onTitle?.(title);
          break;
        }
        case "section_start": {
          const start = toSectionStart(body);
          if (start) onSectionStart?.(start);
          break;
        }
        case "section": {
          const section = toSection(body);
          if (section) onSection?.(section);
          break;
        }
        case "done":
          if (isDoc(body)) doc = body;
          else failure = new ApiError(502, null);
          break;
        case "error":
          failure = new ApiError(502, toDetail(body));
          break;
      }
    },
  );

  if (failure) throw failure;
  if (!doc) throw new ApiError(0, null);
  return doc;
}
