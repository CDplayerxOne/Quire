import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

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

describe("Citation", () => {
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
});
