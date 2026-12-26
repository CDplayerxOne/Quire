import type { AskAnswer } from "@/components/ask/ask-api";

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
