"use client";

import { useEffect, useState, type RefObject } from "react";

/** The most a selection may hold for Ask (backend: AskQuote.text, in code points). */
export const MAX_QUOTE = 5000;

/** What the reader has selected in one text block of the doc. */
export interface TextSelection {
  blockId: string;
  /** The selected text as it reads (rendered text, not markdown), trimmed. */
  text: string;
  /** Where the selection sits in the viewport, to place a button by it. */
  rect: DOMRect;
}

function blockOf(node: Node): HTMLElement | null {
  const element = node instanceof HTMLElement ? node : node.parentElement;
  return element?.closest<HTMLElement>("[data-block-id]") ?? null;
}

function rectOf(range: Range): DOMRect {
  // jsdom has no layout, and no getBoundingClientRect on a range.
  return typeof range.getBoundingClientRect === "function"
    ? range.getBoundingClientRect()
    : new DOMRect();
}

/** The current selection, if it can be a thread's quote: inside one text block of `container`. */
function readSelection(container: HTMLElement | null): TextSelection | null {
  const selection = document.getSelection();
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block || block !== blockOf(range.endContainer)) return null;
  if (block.dataset.blockType !== "text" || !container.contains(block)) return null;
  const text = selection.toString().trim();
  if (!text || Array.from(text).length > MAX_QUOTE) return null;
  return { blockId: block.dataset.blockId ?? "", text, rect: rectOf(range) };
}

/**
 * Watches the reader's selection inside `container` (the doc's article). It
 * reports a selection only when it lies inside one `[data-block-id]` element
 * whose `data-block-type` is "text" and holds at most 5,000 code points once
 * trimmed; otherwise null.
 */
export function useTextSelection(container: RefObject<HTMLElement | null>): TextSelection | null {
  const [current, setCurrent] = useState<TextSelection | null>(null);

  useEffect(() => {
    function onChange() {
      const next = readSelection(container.current);
      setCurrent((now) =>
        now &&
        next &&
        now.blockId === next.blockId &&
        now.text === next.text &&
        sameRect(now.rect, next.rect)
          ? now
          : next,
      );
    }
    document.addEventListener("selectionchange", onChange);
    // The rect is in viewport coordinates: scrolling (the page or any
    // scroller, hence capture) and resizing move the selection without a
    // selectionchange.
    window.addEventListener("scroll", onChange, { capture: true, passive: true });
    window.addEventListener("resize", onChange);
    return () => {
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("scroll", onChange, { capture: true });
      window.removeEventListener("resize", onChange);
    };
  }, [container]);

  return current;
}

function sameRect(a: DOMRect, b: DOMRect): boolean {
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}
