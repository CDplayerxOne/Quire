import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Block } from "@/components/docs/docs-api";

import { ChangeCard, changeCardId } from "./ChangeCard";
import type { ProposedChange } from "./compose-api";

const BASE = {
  session_id: "cs1",
  doc_id: "d1",
  prompt: "Tighten it",
  status: "proposed",
  base_revision: 3,
  created_at: "2026-12-23T10:00:00Z",
  decided_at: null,
} as const;

const TEXT: Block = { id: "b1", type: "text", markdown: "# Paging\n\nPages map to *frames*." };

const EDIT: ProposedChange = {
  ...BASE,
  id: "pc1",
  position: 0,
  summary: "Define a frame",
  kind: "edit_text",
  change: {
    kind: "edit_text",
    anchor: { block_id: "b1", start: 24, end: 30, quote: "frames", prefix: "", suffix: "" },
    markdown: "page frames",
  },
};

const INSERT: ProposedChange = {
  ...BASE,
  id: "pc2",
  position: 1,
  summary: "Add a summary",
  kind: "insert_block",
  change: {
    kind: "insert_block",
    after_block_id: "b1",
    block: { id: "nb1", type: "text", markdown: "## Summary\n\nPaging splits **memory**." },
  },
};

const DELETE: ProposedChange = {
  ...BASE,
  id: "pc3",
  position: 2,
  summary: "Drop the paging section",
  kind: "delete_block",
  change: { kind: "delete_block", block_id: "b1" },
};

/** `block: null` renders a change whose block the doc no longer has. */
function renderCard(
  change: ProposedChange,
  block: Block | null = TEXT,
  extra: { error?: string | null; disabled?: boolean } = {},
) {
  const onDecide = vi.fn();
  render(
    <ChangeCard
      change={change}
      block={block ?? undefined}
      disabled={extra.disabled ?? false}
      error={extra.error ?? null}
      onDecide={onDecide}
    />,
  );
  return onDecide;
}

describe("ChangeCard", () => {
  it("is a group named by its header, focusable by script", () => {
    renderCard(EDIT);
    const card = screen.getByRole("group", { name: "Change 1: edit text" });
    expect(card).toHaveAttribute("id", changeCardId("pc1"));
    expect(card).toHaveAttribute("tabindex", "-1");
  });

  it("edit shows removed and added text with labels", () => {
    renderCard(EDIT);
    const card = screen.getByRole("group", { name: "Change 1: edit text" });
    const removed = card.querySelector("del");
    const added = card.querySelector("ins");
    expect(removed).toHaveTextContent("Removed: frames");
    expect(added).toHaveTextContent("Added: page frames");
    // The changed paragraph's source, around the change.
    expect(card).toHaveTextContent("Pages map to *Removed: framesAdded: page frames*.");
    expect(within(card).getByText("Removed:")).toHaveClass("sr-only");
    expect(within(card).getByText("Added:")).toHaveClass("sr-only");
  });

  it("new block renders its markdown", () => {
    renderCard(INSERT);
    const card = screen.getByRole("group", { name: "Change 2: new text block" });
    expect(within(card).getByRole("heading", { name: "Summary" })).toBeInTheDocument();
    expect(within(card).getByText("memory").tagName).toBe("STRONG");
  });

  it("remove block strikes the text", () => {
    renderCard(DELETE);
    const card = screen.getByRole("group", { name: "Change 3: remove block" });
    const removed = card.querySelector("del");
    expect(removed).toHaveTextContent("Removed: # Paging Pages map to *frames*.");
  });

  it("remove block says what an image or widget removal takes away", () => {
    renderCard(
      { ...DELETE, change: { kind: "delete_block", block_id: "b2" } },
      { id: "b2", type: "image", src: "https://example.com/tlb.png", alt: "A TLB lookup" },
    );
    const card = screen.getByRole("group", { name: "Change 3: remove block" });
    expect(within(card).getByText("Removes this image.")).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "A TLB lookup" })).toBeInTheDocument();
  });

  it("a change that no longer fits offers Reject only", () => {
    renderCard(EDIT, { ...TEXT, markdown: "Something else entirely." });
    const card = screen.getByRole("group", { name: "Change 1: edit text" });
    expect(within(card).getByText("This change no longer fits the doc.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Accept change 1" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Reject change 1" })).toBeEnabled();
  });

  it("a change whose block is gone no longer fits", () => {
    renderCard(DELETE, null);
    expect(screen.getByText("This change no longer fits the doc.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept change 3" })).not.toBeInTheDocument();
  });

  it("an insert whose block it follows is gone no longer fits", () => {
    // The server refuses it on accept, so the card offers Reject only.
    renderCard(INSERT, null);
    const card = screen.getByRole("group", { name: "Change 2: new text block" });
    expect(within(card).getByText("This change no longer fits the doc.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Accept change 2" })).not.toBeInTheDocument();
  });

  it("an insert at the top fits without a block", () => {
    renderCard({ ...INSERT, change: { ...INSERT.change, after_block_id: null } } as ProposedChange, null);
    expect(screen.getByRole("button", { name: "Accept change 2" })).toBeInTheDocument();
  });

  it("is described by why it can't be accepted", () => {
    const message = "This change no longer fits the doc. Reject it, or ask Compose again.";
    renderCard(EDIT, TEXT, { error: message });
    expect(screen.getByRole("group", { name: "Change 1: edit text" })).toHaveAccessibleDescription(
      message,
    );
  });

  it("shows the server's word that it no longer fits, with Reject only", () => {
    const message = "This change no longer fits the doc. Reject it, or ask Compose again.";
    renderCard(EDIT, TEXT, { error: message });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept change 1" })).not.toBeInTheDocument();
  });

  it("buttons are named with the change number", async () => {
    const onDecide = renderCard(INSERT);
    const accept = screen.getByRole("button", { name: "Accept change 2" });
    const reject = screen.getByRole("button", { name: "Reject change 2" });
    expect(accept).toHaveTextContent("Accept");
    expect(reject).toHaveTextContent("Reject");

    await userEvent.click(accept);
    await userEvent.click(reject);
    expect(onDecide.mock.calls).toEqual([["accept"], ["reject"]]);
  });

  it("disables both buttons while a decision is sent", () => {
    renderCard(INSERT, TEXT, { disabled: true });
    expect(screen.getByRole("button", { name: "Accept change 2" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject change 2" })).toBeDisabled();
  });

  it("renders model markdown safely", () => {
    renderCard({
      ...INSERT,
      change: {
        kind: "insert_block",
        after_block_id: null,
        block: {
          id: "nb1",
          type: "text",
          markdown: 'A [link](javascript:alert(1)) and <img src=x onerror="alert(1)">.',
        },
      },
    });
    const card = screen.getByRole("group", { name: "Change 2: new text block" });
    expect(within(card).queryByRole("link")).not.toBeInTheDocument();
    expect(within(card).getByText("link")).toBeInTheDocument();
    expect(card.querySelector("img")).toBeNull();
  });

  it("shows an edit's markdown as text, never as HTML", () => {
    renderCard({
      ...EDIT,
      change: { ...EDIT.change, markdown: "<img src=x onerror=alert(1)>" } as ProposedChange["change"],
    } as ProposedChange);
    const card = screen.getByRole("group", { name: "Change 1: edit text" });
    expect(card.querySelector("img")).toBeNull();
    expect(card).toHaveTextContent("Added: <img src=x onerror=alert(1)>");
  });
});
