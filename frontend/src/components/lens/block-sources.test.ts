import { describe, expect, it } from "vitest";

import type { BlockSource } from "@/components/docs/docs-api";
import type { ChunkRead, SourceRead } from "@/components/stacks/stacks-api";

import { lensForBlock, type SourceLookup } from "./block-sources";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_GONE = "0".repeat(64);

function chunk(id: string, position: number, start: number, end: number, hash: string): ChunkRead {
  return { id, position, start, end, content_hash: hash };
}

function source(id: string, title: string, text: string, chunks: ChunkRead[]): SourceRead {
  return {
    id,
    workspace_id: "w1",
    kind: "text",
    title,
    text,
    chunk_count: chunks.length,
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    chunks,
  };
}

const LECTURE = source("s1", "Lecture 7 slides", "Pages map to frames.The TLB caches.", [
  chunk("k1", 0, 0, 20, HASH_A),
  chunk("k2", 1, 20, 35, HASH_B),
]);

const BOOK = source("s2", "Textbook ch. 9", "Swapping moves pages to disk.", [
  chunk("k9", 0, 0, 29, HASH_C),
]);

function lookup(...entries: [string, SourceLookup][]): Map<string, SourceLookup> {
  return new Map(entries);
}

const cite = (source_id: string, chunk_id: string, content_hash: string): BlockSource => ({
  source_id,
  chunk_id,
  content_hash,
});

describe("lensForBlock", () => {
  it("groups chunks by source in order", () => {
    const result = lensForBlock(
      [cite("s2", "k9", HASH_C), cite("s1", "k2", HASH_B), cite("s1", "k1", HASH_A)],
      lookup(["s1", LECTURE], ["s2", BOOK]),
    );

    expect(result.citations.map((c) => c.source_id)).toEqual(["s2", "s1"]);
    expect(result.citations[0]).toEqual({
      source_id: "s2",
      source_title: "Textbook ch. 9",
      chunk_ids: ["k9"],
      excerpt: "Swapping moves pages to disk.",
    });
    // In the order the source holds them, as a citation's chunks are.
    expect(result.citations[1].chunk_ids).toEqual(["k1", "k2"]);
    expect(result.citations[1].excerpt).toBe("Pages map to frames.");
    expect(result.stale).toBeNull();
    expect(result.unchecked).toBe(false);
  });

  it("current by chunk id", () => {
    const result = lensForBlock([cite("s1", "k2", HASH_B)], lookup(["s1", LECTURE]));
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0].chunk_ids).toEqual(["k2"]);
    expect(result.stale).toBeNull();
  });

  it("current by hash after re-chunking (new id, same hash)", () => {
    const rechunked = source("s1", "Lecture 7 slides", "Intro.Pages map to frames.", [
      chunk("n0", 0, 0, 6, HASH_C),
      chunk("n1", 1, 6, 26, HASH_A),
    ]);
    const result = lensForBlock([cite("s1", "k1", HASH_A)], lookup(["s1", rechunked]));
    expect(result.citations[0].chunk_ids).toEqual(["n1"]);
    expect(result.citations[0].excerpt).toBe("Pages map to frames.");
    expect(result.stale).toBeNull();
  });

  it("a chunk id that now holds other text doesn't count as current", () => {
    const edited = source("s1", "Lecture 7 slides", "Pages map to pages.", [
      chunk("k1", 0, 0, 19, HASH_C),
    ]);
    const result = lensForBlock([cite("s1", "k1", HASH_A)], lookup(["s1", edited]));
    expect(result.citations).toEqual([]);
    expect(result.stale).toEqual({
      reason: "changed",
      href: "/stacks/s1?chunks=k1",
      changed: [{ id: "s1", title: "Lecture 7 slides" }],
    });
  });

  it("changed when no chunk has the hash", () => {
    const result = lensForBlock(
      [cite("s1", "k1", HASH_A), cite("s1", "k7", HASH_GONE)],
      lookup(["s1", LECTURE]),
    );
    // What's still there is still cited; the block is marked for the rest.
    expect(result.citations[0].chunk_ids).toEqual(["k1"]);
    expect(result.stale).toEqual({
      reason: "changed",
      href: "/stacks/s1?chunks=k7",
      changed: [{ id: "s1", title: "Lecture 7 slides" }],
    });
  });

  it("removed on 404", () => {
    const result = lensForBlock(
      [cite("s3", "k5", HASH_A), cite("s1", "k1", HASH_A)],
      lookup(["s1", LECTURE], ["s3", "removed"]),
    );
    expect(result.citations.map((c) => c.source_id)).toEqual(["s1"]);
    expect(result.stale).toEqual({ reason: "removed", href: null, changed: [] });
  });

  it("a changed source wins over a removed one, so the mark can link", () => {
    const result = lensForBlock(
      [cite("s3", "k5", HASH_A), cite("s1", "k7", HASH_GONE)],
      lookup(["s1", LECTURE], ["s3", "removed"]),
    );
    expect(result.stale).toEqual({
      reason: "changed",
      href: "/stacks/s1?chunks=k7",
      changed: [{ id: "s1", title: "Lecture 7 slides" }],
    });
  });

  it("unknown on other errors", () => {
    const result = lensForBlock(
      [cite("s1", "k1", HASH_A), cite("s2", "k9", HASH_C)],
      lookup(["s1", "unknown"], ["s2", BOOK]),
    );
    expect(result.citations.map((c) => c.source_id)).toEqual(["s2"]);
    expect(result.stale).toBeNull();
    expect(result.unchecked).toBe(true);
  });

  it("a source from a server that sends no chunks can't be checked", () => {
    const old: SourceRead = { ...LECTURE, chunks: undefined };
    const result = lensForBlock([cite("s1", "k1", HASH_A)], lookup(["s1", old]));
    expect(result.citations).toEqual([]);
    expect(result.stale).toBeNull();
    expect(result.unchecked).toBe(true);
  });

  it("a source still loading adds nothing yet", () => {
    const result = lensForBlock([cite("s1", "k1", HASH_A)], lookup());
    expect(result).toEqual({ citations: [], stale: null, unchecked: false });
  });

  it("excerpt cut at 600 code points", () => {
    const text = "😀".repeat(700);
    const long = source("s1", "Emoji", text, [chunk("k1", 0, 0, 700, HASH_A)]);
    const { excerpt } = lensForBlock([cite("s1", "k1", HASH_A)], lookup(["s1", long])).citations[0];
    expect(Array.from(excerpt)).toHaveLength(601);
    expect(excerpt.endsWith("😀…")).toBe(true);
  });

  it("links use the current chunk id", () => {
    const rechunked = source("s1", "Lecture 7 slides", "x Pages map to frames.", [
      chunk("new-id", 0, 2, 22, HASH_A),
    ]);
    const result = lensForBlock(
      [cite("s1", "k1", HASH_A), cite("s1", "k1", HASH_A)],
      lookup(["s1", rechunked]),
    );
    expect(result.citations[0].chunk_ids).toEqual(["new-id"]);
  });

  it("stale lists the changed sources with titles, in block order", () => {
    const result = lensForBlock(
      [cite("s2", "k8", HASH_GONE), cite("s1", "k1", HASH_A), cite("s1", "k7", HASH_GONE)],
      lookup(["s1", LECTURE], ["s2", BOOK]),
    );
    expect(result.stale?.changed).toEqual([
      { id: "s2", title: "Textbook ch. 9" },
      { id: "s1", title: "Lecture 7 slides" },
    ]);
    // The link still opens the first changed source's passage.
    expect(result.stale?.href).toBe("/stacks/s2?chunks=k8");
  });

  it("a removed-only block lists no changed sources", () => {
    const result = lensForBlock([cite("s3", "k5", HASH_A)], lookup(["s3", "removed"]));
    expect(result.stale).toEqual({ reason: "removed", href: null, changed: [] });
  });

  it("one changed and one removed is changed, listing only the changed one", () => {
    const result = lensForBlock(
      [cite("s3", "k5", HASH_A), cite("s2", "k8", HASH_GONE)],
      lookup(["s2", BOOK], ["s3", "removed"]),
    );
    expect(result.stale?.reason).toBe("changed");
    expect(result.stale?.changed).toEqual([{ id: "s2", title: "Textbook ch. 9" }]);
  });
});
