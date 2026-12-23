import type { TextAnchor } from "./compose-api";

/** An edit laid over its block's markdown source, for the change card to show. */
export interface EditDiff {
  /** False when the quote can't be found exactly once: the card then offers Reject only. */
  fits: boolean;
  /** The changed paragraph's text before the range ("…" where it was cut). */
  before: string;
  removed: string;
  added: string;
  /** The changed paragraph's text after the range ("…" where it was cut). */
  after: string;
}

/** The most context shown on each side of an edit, in code points. */
export const CONTEXT_LIMIT = 280;

const PARAGRAPH_BREAK = "\n\n";

/**
 * Where `anchor` falls in `markdown`, as UTF-16 indexes. Anchors count code
 * points (SPEC §10), so the offset is converted first. A quote that moved is
 * found again only when it occurs exactly once.
 */
function locate(markdown: string, anchor: TextAnchor): number | null {
  const points = Array.from(markdown);
  if (anchor.start <= points.length) {
    const at = points.slice(0, anchor.start).join("").length;
    if (markdown.startsWith(anchor.quote, at)) return at;
  }
  if (!anchor.quote) return null;
  const first = markdown.indexOf(anchor.quote);
  if (first === -1 || markdown.indexOf(anchor.quote, first + 1) !== -1) return null;
  return first;
}

function lastPoints(text: string, limit: number): string {
  const points = Array.from(text);
  return points.length > limit ? `…${points.slice(-limit).join("")}` : text;
}

function firstPoints(text: string, limit: number): string {
  const points = Array.from(text);
  return points.length > limit ? `${points.slice(0, limit).join("")}…` : text;
}

/**
 * Splits an edit's block around the anchored range, keeping only the changed
 * paragraph as context. It's a preview: the server anchors the edit again
 * when it's accepted, and refuses it if it no longer fits.
 */
export function editDiff(markdown: string, anchor: TextAnchor, replacement: string): EditDiff {
  const at = locate(markdown, anchor);
  if (at === null) return { fits: false, before: "", removed: "", added: replacement, after: "" };

  const end = at + anchor.quote.length;
  const breakBefore = markdown.lastIndexOf(PARAGRAPH_BREAK, at - PARAGRAPH_BREAK.length);
  const paragraphStart =
    breakBefore === -1 || at < PARAGRAPH_BREAK.length ? 0 : breakBefore + PARAGRAPH_BREAK.length;
  const breakAfter = markdown.indexOf(PARAGRAPH_BREAK, end);
  const paragraphEnd = breakAfter === -1 ? markdown.length : breakAfter;

  return {
    fits: true,
    before: lastPoints(markdown.slice(paragraphStart, at), CONTEXT_LIMIT),
    removed: anchor.quote,
    added: replacement,
    after: firstPoints(markdown.slice(end, paragraphEnd), CONTEXT_LIMIT),
  };
}
