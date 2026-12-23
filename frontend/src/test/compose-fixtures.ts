import type { ComposeResult, ProposedChange } from "@/components/compose/compose-api";

/*
 * A Compose run as the backend's stream route sends it (backend README,
 * "Compose API": Streaming). Synthetic, in the documented shape.
 */

const SESSION = {
  id: "cs1",
  doc_id: "d1",
  created_at: "2026-12-23T10:00:00Z",
  updated_at: "2026-12-23T10:00:00Z",
};

function change(position: number, rest: Pick<ProposedChange, "kind" | "change" | "summary">) {
  return {
    id: `pc${position + 1}`,
    session_id: SESSION.id,
    doc_id: "d1",
    position,
    prompt: "Add a summary",
    status: "proposed",
    base_revision: 3,
    created_at: "2026-12-23T10:00:00Z",
    decided_at: null,
    ...rest,
  } as ProposedChange;
}

export const COMPOSE_RESULT: ComposeResult = {
  session: SESSION,
  message: "I've proposed two changes. Nothing changes until you accept them.",
  changes: [
    change(0, {
      kind: "edit_text",
      summary: "Define a page frame where it's first used.",
      change: {
        kind: "edit_text",
        anchor: {
          block_id: "b1",
          start: 17,
          end: 23,
          quote: "frames",
          prefix: "Pages map to *",
          suffix: "*.",
        },
        markdown: "frames (fixed-size blocks of physical memory)",
      },
    }),
    change(1, {
      kind: "insert_block",
      summary: "Add a short summary at the end.",
      change: {
        kind: "insert_block",
        after_block_id: "b4",
        block: { id: "nb1", type: "text", markdown: "## Summary\n\nPaging splits memory." },
      },
    }),
  ],
};

/** One SSE event, framed as the backend frames it. */
export function sseEvent(event: string, data: unknown): string {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  return `event: ${event}\n${text
    .split("\n")
    .map((line) => `data: ${line}`)
    .join("\n")}\n\n`;
}

/** A whole successful run: every progress step, a keep-alive, then done. */
export function composeEvents(result: ComposeResult = COMPOSE_RESULT): string {
  return [
    sseEvent("progress", { step: "reading" }),
    ": keep-alive\n\n",
    sseEvent("progress", { step: "thinking" }),
    sseEvent("progress", { step: "writing", changes: 0 }),
    sseEvent("progress", { step: "writing", changes: 1 }),
    sseEvent("progress", { step: "writing", changes: 2 }),
    sseEvent("done", result),
  ].join("");
}
