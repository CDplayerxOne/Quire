import type { AskAnswer } from "@/components/ask/ask-api";
import type { ComposeResult } from "@/components/compose/compose-api";

import { sseEvent } from "./compose-fixtures";

/*
 * An Ask answer as the backend's stream route sends it (backend README, "Ask
 * API"). Synthetic, in the documented shape: `done` carries segments of plain
 * text, each listing indexes into `citations`.
 */

export const ASK_ANSWER: AskAnswer = {
  segments: [
    { text: "A page is a fixed-size block of virtual memory.", citations: [0] },
    { text: " The TLB caches recent translations.", citations: [1, 0] },
    { text: " That's all the sources say.", citations: [] },
  ],
  citations: [
    {
      source_id: "s1",
      source_title: "Lecture 7 slides",
      chunk_ids: ["c1", "c2"],
      start: 0,
      end: 120,
      excerpt: "Pages are fixed-size blocks of virtual memory.",
    },
    {
      source_id: "s2",
      source_title: "Textbook ch. 9",
      chunk_ids: ["c9"],
      start: 400,
      end: 610,
      excerpt: "The TLB is a small cache of recent translations.",
    },
  ],
  model: "claude-opus-5-5",
};

/** The answer's text deltas, as the stream's `text` events send them. */
export const ASK_DELTAS = ["A page is a fixed-size block", " of virtual memory. The TLB…"];

/** A whole successful answer: every progress step, a keep-alive, text deltas, then done. */
export function askEvents(answer: AskAnswer = ASK_ANSWER, deltas: string[] = ASK_DELTAS): string {
  return [
    sseEvent("progress", { step: "reading" }),
    ": keep-alive\n\n",
    sseEvent("progress", { step: "thinking" }),
    sseEvent("progress", { step: "writing" }),
    ...deltas.map((text) => sseEvent("text", { text })),
    sseEvent("done", answer),
  ].join("");
}

/**
 * What `POST /docs/{id}/ask/promote` answers (backend README, "Ask API":
 * Promote): a new Compose session with one proposed quote block. Synthetic,
 * in ComposeResult's shape.
 */
export function promoteResult(
  options: {
    question?: string;
    afterBlockId?: string | null;
    markdown?: string;
    sessionId?: string;
    changeId?: string;
  } = {},
): ComposeResult {
  const {
    question = "What's a page?",
    afterBlockId = "b1",
    markdown = "> **What's a page?**\n>\n> A fixed-size block of virtual memory.",
    sessionId = "cs9",
    changeId = "pp1",
  } = options;
  const session = {
    id: sessionId,
    doc_id: "d1",
    created_at: "2026-12-26T10:00:00Z",
    updated_at: "2026-12-26T10:00:00Z",
  };
  return {
    session,
    message: "Promoted from Ask. Accept or reject it in the doc.",
    changes: [
      {
        id: changeId,
        session_id: sessionId,
        doc_id: "d1",
        position: 0,
        kind: "insert_block",
        summary: "Promoted from Ask",
        prompt: question,
        status: "proposed",
        base_revision: 3,
        created_at: "2026-12-26T10:00:00Z",
        decided_at: null,
        change: {
          kind: "insert_block",
          after_block_id: afterBlockId,
          block: {
            id: "qb1",
            type: "text",
            markdown,
            sources: [{ source_id: "s1", chunk_id: "c1", content_hash: "h1" }],
          },
        },
      },
    ],
  };
}

/** An answer as a newer model writes it, for Promote's tests. */
export const ASK_ANSWER_5_6: AskAnswer = { ...ASK_ANSWER, model: "claude-opus-5-6" };
