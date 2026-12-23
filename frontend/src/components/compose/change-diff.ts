import type { TextAnchor } from "./compose-api";

/** An edit laid over its block's markdown source, for the change card to show. */
export interface EditDiff {
  /** False when the quote is gone from the block: the card then offers Reject only. */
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

/** The stored prefix and suffix are at most this many code points (backend anchors.py). */
const ANCHOR_CONTEXT = 32;

/** How many code points `a` and `b` share from their starts. */
function sharedStart(a: string[], b: string[]): number {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count += 1;
  return count;
}

/** How many code points `a` and `b` share from their ends. */
function sharedEnd(a: string[], b: string[]): number {
  let count = 0;
  while (
    count < a.length &&
    count < b.length &&
    a[a.length - 1 - count] === b[b.length - 1 - count]
  ) {
    count += 1;
  }
  return count;
}

/** Whether rank `a` sorts before rank `b`, comparing in order like a tuple. */
function ranksBefore(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * Where `anchor` falls in `markdown`, as a UTF-16 index, found again the way
 * the server does on accept (backend `anchors.reanchor`): at its old offsets
 * if the quote is still there, otherwise the occurrence whose surrounding text
 * best matches the stored prefix and suffix, then the one nearest the old
 * start, then the earliest. Anchors count code points (SPEC §10).
 */
function locate(markdown: string, anchor: TextAnchor): number | null {
  const points = Array.from(markdown);
  // The UTF-16 index where each code point starts, and one past the end.
  const unitAt: number[] = [0];
  for (const point of points) unitAt.push(unitAt[unitAt.length - 1] + point.length);

  if (anchor.start <= points.length && markdown.startsWith(anchor.quote, unitAt[anchor.start])) {
    return unitAt[anchor.start];
  }
  if (!anchor.quote) return null;

  const pointAt = new Map(unitAt.map((unit, point) => [unit, point]));

  const quoteLength = Array.from(anchor.quote).length;
  const prefix = Array.from(anchor.prefix);
  const suffix = Array.from(anchor.suffix);
  let best: { unit: number; rank: [number, number, number] } | null = null;
  for (let unit = markdown.indexOf(anchor.quote); unit !== -1; ) {
    const start = pointAt.get(unit);
    if (start !== undefined) {
      const end = start + quoteLength;
      const context =
        sharedEnd(points.slice(Math.max(0, start - ANCHOR_CONTEXT), start), prefix) +
        sharedStart(points.slice(end, end + ANCHOR_CONTEXT), suffix);
      const rank: [number, number, number] = [-context, Math.abs(start - anchor.start), start];
      if (best === null || ranksBefore(rank, best.rank)) best = { unit, rank };
    }
    unit = markdown.indexOf(anchor.quote, unit + 1);
  }
  return best?.unit ?? null;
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
