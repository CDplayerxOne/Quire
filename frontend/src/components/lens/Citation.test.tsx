import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Citation } from "./Citation";
import type { CitationRef } from "./citations";

const CITATION: CitationRef = {
  source_id: "s1",
  source_title: "Lecture 8: Paging",
  chunk_ids: ["c1", "c2"],
  excerpt: "Pages map to frames.\nThe TLB caches translations.",
};

function renderCitation(citation: CitationRef = CITATION) {
  return render(
    <p>
      Paging splits memory into frames.
      <Citation n={2} citation={citation} />
      <button type="button">After</button>
    </p>,
  );
}

const trigger = () => screen.getByRole("button", { name: "Source 2: Lecture 8: Paging" });

const popoverOf = (button: HTMLElement) =>
  document.getElementById(button.getAttribute("aria-controls") ?? "") as HTMLElement;

/** A DOMRect for jsdom, which has no layout. */
const rect = (left: number, width: number, top = 0, height = 20): DOMRect =>
  ({
    left,
    right: left + width,
    width,
    top,
    bottom: top + height,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

/**
 * Lays out an open popover as a browser would: its left edge sits at the number
 * (`at`), it's as wide as its text (320px here) up to its max-width, and the
 * translateX shift moves it. Returns the popover's box as the window sees it.
 */
function layOutPopover(popover: HTMLElement, at: number) {
  vi.spyOn(popover, "getBoundingClientRect").mockImplementation(() => {
    const cap = Number.parseFloat(popover.style.maxWidth);
    const width = Number.isNaN(cap) ? 320 : Math.min(320, cap);
    const shift = /translateX\((-?[\d.]+)px\)/.exec(popover.style.transform);
    return rect(at + (shift ? Number(shift[1]) : 0), width);
  });
}

/** Gives a scrolling box a layout: its border box and its inner (client) width. */
function layOutBox(box: HTMLElement, left: number, width: number) {
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(rect(left, width, 0, 400));
  Object.defineProperty(box, "clientLeft", { configurable: true, value: 0 });
  Object.defineProperty(box, "clientWidth", { configurable: true, value: width });
}

describe("Citation", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is a button named by its number and source", () => {
    renderCitation();
    const button = trigger();
    expect(button).toHaveTextContent("2");
    expect(button.closest("sup")).not.toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
    // The closed popover stays in the page, hidden, so aria-controls names something.
    expect(screen.getByText(/Pages map to frames/)).not.toBeVisible();
  });

  it("opens on focus and on Enter, closes on Escape and returns focus", async () => {
    const user = userEvent.setup();
    renderCitation();
    await user.tab();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    const popover = document.getElementById(trigger().getAttribute("aria-controls") ?? "");
    expect(popover).toBeVisible();

    await user.keyboard("{Escape}");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    // Enter again keeps it open: focus already opened it, and Enter is no toggle.
    await user.keyboard("{Enter}");
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    // Escape from the link inside closes it too, and focus goes back to the number.
    await user.tab();
    expect(screen.getByRole("link", { name: "Open in Stacks" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes when focus leaves it", async () => {
    const user = userEvent.setup();
    renderCitation();
    await user.tab();
    await user.tab(); // the link inside
    await user.tab(); // out, to the next button
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("opens on hover and closes when the pointer leaves", async () => {
    const user = userEvent.setup();
    renderCitation();
    await user.hover(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    await user.unhover(trigger());
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape when only the pointer opened it, before the page's own Escape", async () => {
    // Content shown on hover must be dismissible without moving the pointer
    // (WCAG 1.4.13), and the first Escape is the popover's, not the thread's.
    const user = userEvent.setup();
    const pageEscape = vi.fn();
    render(
      <div
        onKeyDown={(event) => {
          if (event.key === "Escape") pageEscape();
        }}
      >
        <textarea aria-label="Question" />
        <p>
          Paging splits memory into frames.
          <Citation n={2} citation={CITATION} />
        </p>
      </div>,
    );
    const question = screen.getByRole("textbox", { name: "Question" });
    question.focus();
    await user.hover(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(question).toHaveFocus();
    expect(pageEscape).not.toHaveBeenCalled();

    // Once it's closed, Escape is the page's again.
    await user.keyboard("{Escape}");
    expect(pageEscape).toHaveBeenCalledTimes(1);
  });

  it("shows the source title and the excerpt as text", async () => {
    const user = userEvent.setup();
    const excerpt = '<img src=x onerror="alert(1)"> **not bold**';
    renderCitation({ ...CITATION, excerpt });
    await user.click(trigger());
    expect(screen.getByText(excerpt)).toBeInTheDocument();
    expect(screen.getByText(excerpt)).toHaveClass("whitespace-pre-wrap");
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByText("Lecture 8: Paging").length).toBeGreaterThan(0);
  });

  it("links to the passage in Stacks", async () => {
    const user = userEvent.setup();
    renderCitation();
    await user.click(trigger());
    expect(screen.getByRole("link", { name: "Open in Stacks" })).toHaveAttribute(
      "href",
      "/stacks/s1?chunks=c1,c2",
    );
  });

  describe("where the popover goes", () => {
    it("stays fully inside a scrolling card narrower than the popover", async () => {
      // The Ask card: 288px wide (padding box), scrolls, so it clips what overflows it.
      const user = userEvent.setup();
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(1600);
      render(
        <div data-testid="card" style={{ overflowY: "auto" }}>
          <p>
            A line wraps at the card edge.
            <Citation n={2} citation={CITATION} />
          </p>
        </div>,
      );
      layOutBox(screen.getByTestId("card"), 1000, 288);
      const popover = popoverOf(trigger());
      layOutPopover(popover, 1200);

      await user.click(trigger());
      const box = popover.getBoundingClientRect();
      // 8px inside the card on both sides: at most 272px wide, from 1008 to 1280.
      expect(box.width).toBe(272);
      expect(box.left).toBeGreaterThanOrEqual(1008);
      expect(box.right).toBeLessThanOrEqual(1280);
    });

    it("stays inside the window when the window is the tighter edge", async () => {
      const user = userEvent.setup();
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(375);
      render(
        <div data-testid="card" style={{ overflow: "hidden" }}>
          <p>
            Paging splits memory into frames.
            <Citation n={2} citation={CITATION} />
          </p>
        </div>,
      );
      layOutBox(screen.getByTestId("card"), 0, 600);
      const popover = popoverOf(trigger());
      layOutPopover(popover, 200);

      await user.click(trigger());
      const box = popover.getBoundingClientRect();
      // 16px inside the window: 343px across, so the popover keeps its 320px.
      expect(box.width).toBe(320);
      expect(box.left).toBeGreaterThanOrEqual(16);
      expect(box.right).toBeLessThanOrEqual(359);
    });

    it("leaves an unclipped popover where it opened, and resets when it closes", async () => {
      const user = userEvent.setup();
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
      renderCitation();
      const popover = popoverOf(trigger());
      layOutPopover(popover, 100);

      await user.click(trigger());
      expect(popover.getBoundingClientRect().left).toBe(100);
      expect(popover.getBoundingClientRect().width).toBe(320);

      await user.keyboard("{Escape}");
      expect(popover.style.transform).toBe("");
      expect(popover.style.maxWidth).toBe("");
    });

    it("ignores an inline element marked overflow-hidden, which clips nothing", async () => {
      const user = userEvent.setup();
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
      render(
        <p>
          <span data-testid="inline" style={{ overflow: "hidden" }}>
            Paging splits memory into frames.
            <Citation n={2} citation={CITATION} />
          </span>
        </p>,
      );
      // An inline box has no client width; overflow doesn't apply to it.
      layOutBox(screen.getByTestId("inline"), 0, 0);
      const popover = popoverOf(trigger());
      layOutPopover(popover, 100);

      await user.click(trigger());
      expect(popover.getBoundingClientRect().left).toBe(100);
      expect(popover.getBoundingClientRect().width).toBe(320);
    });

    it("ignores a box that doesn't clip", async () => {
      const user = userEvent.setup();
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
      render(
        <div data-testid="column" style={{ overflowY: "clip" }}>
          <p>
            Paging splits memory into frames.
            <Citation n={2} citation={CITATION} />
          </p>
        </div>,
      );
      // overflow-y: clip leaves overflow-x visible, so the popover may pass its edge.
      layOutBox(screen.getByTestId("column"), 0, 200);
      const popover = popoverOf(trigger());
      layOutPopover(popover, 100);

      await user.click(trigger());
      expect(popover.getBoundingClientRect().left).toBe(100);
      expect(popover.getBoundingClientRect().width).toBe(320);
    });
  });
});
