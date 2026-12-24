"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { passageHref } from "@/components/stacks/stacks-api";

import type { CitationRef } from "./citations";

/** How long the pointer may be away before the popover closes, so it can cross the gap. */
const CLOSE_DELAY_MS = 150;

/** Keeps the popover this far inside the window. */
const WINDOW_EDGE_PX = 16;

/** Keeps the popover this far inside a box that scrolls or clips it, like the Ask card. */
const BOX_EDGE_PX = 8;

/** The popover's widest, before the space around it narrows it. */
const MAX_WIDTH_PX = 320;

/**
 * Whether an element cuts off what overflows it sideways. A box that scrolls
 * one way scrolls the other too (overflow-y: auto makes overflow-x auto), so the
 * popover's left edge would be lost and its right edge would add a scrollbar.
 * Only `clip` leaves the other direction visible.
 */
function clipsSideways(element: Element): boolean {
  const { display, overflowX, overflowY } = getComputedStyle(element);
  // Overflow doesn't apply to inline boxes, so an inline `overflow-hidden` clips nothing.
  if (display === "inline" || display === "contents") return false;
  return overflowX !== "visible" || (overflowY !== "visible" && overflowY !== "clip");
}

/** The horizontal room the popover has: the window, narrowed by every box that clips it. */
function roomAround(from: Element): { left: number; right: number } {
  let left = WINDOW_EDGE_PX;
  let right = window.innerWidth - WINDOW_EDGE_PX;
  for (let el = from.parentElement; el && el !== document.body; el = el.parentElement) {
    if (!clipsSideways(el)) continue;
    // The inner (padding) box: past the border, short of a vertical scrollbar.
    const inner = el.getBoundingClientRect().left + el.clientLeft;
    left = Math.max(left, inner + BOX_EDGE_PX);
    right = Math.min(right, inner + el.clientWidth - BOX_EDGE_PX);
  }
  return { left, right };
}

export interface CitationProps {
  /** The number shown, counted from 1 in the answer or doc. */
  n: number;
  citation: CitationRef;
}

/**
 * A superscript citation (DESIGN.md, Citations). Hover, focus, Enter or Space opens
 * a popover with the source, the excerpt and a link to the passage in Stacks.
 * It's a disclosure, not a tooltip, because the popover holds a link.
 */
export function Citation({ n, citation }: CitationProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const hovered = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Escape sends focus back to the button; that focus mustn't open it again.
  const refocusing = useRef(false);

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);

  // Keep the whole popover in view: inside the window on narrow screens, and
  // inside a box that scrolls or clips it (the Ask card is narrower than 320px).
  // It's narrowed to the room there is, then moved left as far as it must be.
  // Set on the element before paint, so it never shows clipped first.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.style.maxWidth = "";
    el.style.transform = "";
    if (!open) return;
    const room = roomAround(el);
    el.style.maxWidth = `${Math.max(0, Math.min(MAX_WIDTH_PX, room.right - room.left))}px`;
    const box = el.getBoundingClientRect();
    let shift = 0;
    if (box.right > room.right) shift = room.right - box.right;
    if (box.left + shift < room.left) shift = room.left - box.left;
    if (shift) el.style.transform = `translateX(${shift}px)`;
  }, [open]);

  const focusInside = () => wrapper.current?.contains(document.activeElement) ?? false;

  // Escape closes it wherever focus is, also when only the pointer opened it
  // (WCAG 1.4.13). It's caught before the page's own handlers, so the first
  // Escape closes the popover and not, say, the thread around it.
  useEffect(() => {
    if (!open) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      setOpen(false);
      if (!wrapper.current?.contains(document.activeElement)) return;
      refocusing.current = true;
      button.current?.focus();
      refocusing.current = false;
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [open]);

  return (
    <span
      ref={wrapper}
      className="relative"
      onMouseEnter={() => {
        hovered.current = true;
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={() => {
        hovered.current = false;
        cancelClose();
        closeTimer.current = setTimeout(() => {
          if (!focusInside()) setOpen(false);
        }, CLOSE_DELAY_MS);
      }}
      onFocus={() => {
        if (!refocusing.current) setOpen(true);
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && wrapper.current?.contains(next)) return;
        if (!hovered.current) setOpen(false);
      }}
    >
      <sup className="align-super text-[11px] leading-none">
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={popoverId}
          aria-label={`Source ${n}: ${citation.source_title}`}
          // Enter and Space open it (a click); they never close it, since focus already opened it.
          onClick={() => setOpen(true)}
          className="relative rounded-sm px-0.5 font-medium text-muted transition-colors hover:bg-accent hover:text-ground focus-visible:bg-accent focus-visible:text-ground aria-expanded:bg-accent aria-expanded:text-ground pointer-coarse:before:absolute pointer-coarse:before:-inset-4 pointer-coarse:before:content-['']"
        >
          {n}
        </button>
      </sup>
      <span
        ref={panel}
        id={popoverId}
        hidden={!open}
        // The padding bridges the gap to the number, so the pointer can reach the link.
        className="absolute top-full left-0 z-30 block w-max max-w-[min(320px,calc(100vw-32px))] pt-2 text-left"
      >
        <span className="flex flex-col items-start gap-2 rounded-xl bg-surface-3 p-4 shadow-float">
          <span className="text-[13px] font-semibold text-fg [overflow-wrap:anywhere]">
            {citation.source_title}
          </span>
          <span className="line-clamp-6 text-[13px] leading-[1.5] whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
            {citation.excerpt}
          </span>
          <Link
            href={passageHref(citation.source_id, citation.chunk_ids)}
            className="-mx-1 inline-flex min-h-11 items-center rounded-lg px-1 text-sm font-medium text-fg underline underline-offset-4 hover:text-body"
          >
            Open in Stacks
          </Link>
        </span>
      </span>
    </span>
  );
}
