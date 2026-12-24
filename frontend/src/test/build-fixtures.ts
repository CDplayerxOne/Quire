import type { Doc } from "@/components/docs/docs-api";

/*
 * A doc build as the backend's stream route sends it (backend README, "Docs
 * API": Building a doc (stream)). Synthetic, in the documented shape: the
 * events stream the sections as a preview, and `done` carries the stored doc.
 */

export const BUILT_DOC: Doc = {
  id: "d9",
  workspace_id: "w1",
  title: "Midterm study guide",
  revision: 1,
  created_at: "2026-12-24T10:00:00Z",
  updated_at: "2026-12-24T10:00:00Z",
  blocks: [
    { id: "b1", type: "text", markdown: "A guide to the first half of the course." },
    { id: "b2", type: "text", markdown: "## CPU scheduling\n\nRound robin gives each job a slice." },
    { id: "b3", type: "text", markdown: "## Virtual memory\n\nPages map to frames." },
  ],
};

export function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * The section events for BUILT_DOC, in the order the route sends them. The
 * intro (index 0, heading "") has no section_start: it's known only once written.
 */
export function sectionEvents(): string {
  return (
    sse("title", { title: "Midterm study guide" }) +
    sse("section", { index: 0, heading: "", markdown: "A guide to the first half of the course." }) +
    sse("section_start", { index: 1, heading: "CPU scheduling" }) +
    sse("section", {
      index: 1,
      heading: "CPU scheduling",
      markdown: "## CPU scheduling\n\nRound robin gives each job a slice.",
    }) +
    sse("section_start", { index: 2, heading: "Virtual memory" }) +
    sse("section", {
      index: 2,
      heading: "Virtual memory",
      markdown: "## Virtual memory\n\nPages map to frames.",
    })
  );
}

/** A whole successful build: progress, a keep-alive, the sections, then done. */
export function buildEvents(doc: Doc = BUILT_DOC): string {
  return (
    sse("progress", { step: "reading" }) +
    ": keep-alive\n\n" +
    sse("progress", { step: "thinking" }) +
    sse("progress", { step: "writing" }) +
    sectionEvents() +
    sse("done", doc)
  );
}
