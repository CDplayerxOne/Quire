import { describe, expect, it } from "vitest";

import type { TextAnchor } from "./compose-api";
import { editDiff } from "./change-diff";

function anchor(start: number, end: number, quote: string): TextAnchor {
  return { block_id: "b1", start, end, quote, prefix: "", suffix: "" };
}

describe("editDiff", () => {
  it("splits a block around the anchored range", () => {
    const markdown = "# Paging\n\nPages map to *frames*.";
    expect(editDiff(markdown, anchor(24, 30, "frames"), "page frames")).toEqual({
      fits: true,
      before: "Pages map to *",
      removed: "frames",
      added: "page frames",
      after: "*.",
    });
  });

  it("finds the quote again when it moved", () => {
    const markdown = "New first line.\n\nPages map to *frames*.";
    expect(editDiff(markdown, anchor(14, 20, "frames"), "slots")).toMatchObject({
      fits: true,
      before: "Pages map to *",
      removed: "frames",
      added: "slots",
      after: "*.",
    });
  });

  it("does not fit when the quote is gone", () => {
    expect(editDiff("Nothing here.", anchor(0, 6, "frames"), "x").fits).toBe(false);
    // Past the end of the block.
    expect(editDiff("Short.", anchor(40, 40, ""), "x").fits).toBe(false);
  });

  // The server re-anchors a quote that occurs more than once (anchors.py), so
  // the preview picks the same occurrence instead of hiding Accept.
  it("picks a repeated quote by its surrounding text, as the server does", () => {
    // An earlier accepted change put a second "frames" before this one.
    const markdown = "Real frames: pages map to frames.";
    const moved = { ...anchor(13, 19, "frames"), prefix: "Pages map to ", suffix: "." };
    expect(editDiff(markdown, moved, "slots")).toEqual({
      fits: true,
      before: "Real frames: pages map to ",
      removed: "frames",
      added: "slots",
      after: ".",
    });
  });

  it("breaks a tie by the occurrence nearest the old offset", () => {
    expect(editDiff("frames and frames", anchor(3, 9, "frames"), "x")).toMatchObject({
      fits: true,
      before: "",
      after: " and frames",
    });
    expect(editDiff("frames and frames", anchor(9, 15, "frames"), "x")).toMatchObject({
      fits: true,
      before: "frames and ",
      after: "",
    });
  });

  it("measures nearness in code points", () => {
    // Six emoji: "frames" starts at code points 6 and 14 (UTF-16 12 and 20).
    const markdown = `${"🙂".repeat(6)}frames--frames`;
    expect(editDiff(markdown, anchor(11, 17, "frames"), "x")).toMatchObject({
      fits: true,
      before: `${"🙂".repeat(6)}frames--`,
      after: "",
    });
  });

  it("cuts long context at paragraph breaks with an ellipsis", () => {
    const earlier = "An earlier paragraph.";
    const long = "a".repeat(300);
    const markdown = `${earlier}\n\n${long}TARGET${long}\n\nA later paragraph.`;
    const start = Array.from(`${earlier}\n\n${long}`).length;
    const diff = editDiff(markdown, anchor(start, start + 6, "TARGET"), "new");
    expect(diff.fits).toBe(true);
    // Context stays inside the changed paragraph, at most 280 characters a side.
    expect(diff.before).toBe(`…${"a".repeat(280)}`);
    expect(diff.after).toBe(`${"a".repeat(280)}…`);
    expect(diff.before).not.toContain("earlier");
    expect(diff.after).not.toContain("later");

    const short = editDiff("One.\n\nTwo words.\n\nThree.", anchor(6, 9, "Two"), "2");
    expect(short).toMatchObject({ before: "", removed: "Two", after: " words." });
  });

  it("counts offsets in code points", () => {
    // The backend's anchors count code points; the emoji is two UTF-16 units.
    const markdown = "🙂 Pages map to frames.";
    expect(Array.from(markdown).indexOf("f")).toBe(15);
    expect(editDiff(markdown, anchor(15, 21, "frames"), "slots")).toEqual({
      fits: true,
      before: "🙂 Pages map to ",
      removed: "frames",
      added: "slots",
      after: ".",
    });
  });

  it("keeps an emoji whole where the context is cut", () => {
    const markdown = `${"🙂".repeat(300)}X`;
    const diff = editDiff(markdown, anchor(300, 301, "X"), "Y");
    expect(diff.before).toBe(`…${"🙂".repeat(280)}`);
  });
});
