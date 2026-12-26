import { describe, expect, it } from "vitest";

import type { TextBlock } from "@/components/docs/docs-api";

import type { StaleInfo } from "./block-sources";
import { proposeUpdate } from "./propose-update";

const block = (markdown: string): TextBlock => ({ id: "b1", type: "text", markdown });

const changed = (...sources: { id: string; title: string }[]): StaleInfo => ({
  reason: "changed",
  href: sources[0] ? `/stacks/${sources[0].id}?chunks=k1` : null,
  changed: sources,
});

const REMOVED: StaleInfo = { reason: "removed", href: null, changed: [] };

const LECTURE = { id: "s1", title: "Lecture 7 slides" };
const BOOK = { id: "s2", title: "Textbook ch. 9" };

describe("proposeUpdate", () => {
  it("quotes the opening with whitespace collapsed", () => {
    const { prompt } = proposeUpdate(
      block("  ## Paging\n\n  Pages map to\tframes.  "),
      changed(LECTURE),
    );
    expect(prompt).toBe(
      "Update the block that starts “## Paging Pages map to frames.” so it matches “Lecture 7 slides” as it is now.",
    );
  });

  it("cuts the opening at 80 code points with …", () => {
    const { prompt } = proposeUpdate(block("😀".repeat(100)), changed(LECTURE));
    const opening = prompt.slice(prompt.indexOf("“") + 1, prompt.indexOf("”"));
    expect(Array.from(opening)).toHaveLength(81);
    expect(opening).toBe(`${"😀".repeat(80)}…`);
  });

  it("doesn't add … when the opening fits", () => {
    const text = "a".repeat(80);
    const { prompt } = proposeUpdate(block(text), changed(LECTURE));
    expect(prompt).toContain(`“${text}”`);
  });

  it("names one changed source", () => {
    expect(proposeUpdate(block("Swapping."), changed(BOOK))).toEqual({
      prompt: "Update the block that starts “Swapping.” so it matches “Textbook ch. 9” as it is now.",
      sourceIds: ["s2"],
    });
  });

  it("several changed sources say its sources", () => {
    expect(proposeUpdate(block("Swapping."), changed(BOOK, LECTURE))).toEqual({
      prompt: "Update the block that starts “Swapping.” so it matches its sources as they are now.",
      sourceIds: ["s2", "s1"],
    });
  });

  it("picks at most 20 changed sources", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `s${i}`, title: `Source ${i}` }));
    const { sourceIds } = proposeUpdate(block("Text."), changed(...many));
    expect(sourceIds).toEqual(many.slice(0, 20).map((s) => s.id));
  });

  it("a removed source picks nothing and asks to update or remove", () => {
    expect(proposeUpdate(block("The TLB caches."), REMOVED)).toEqual({
      prompt:
        "The block that starts “The TLB caches.” came from a source that was removed from Stacks. Update it from what's still in Stacks, or remove it.",
      sourceIds: [],
    });
  });
});
