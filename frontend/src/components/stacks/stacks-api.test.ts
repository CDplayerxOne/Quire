import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import { server } from "@/test/msw";

import {
  chunkIdsFromParam,
  getSource,
  indexSource,
  kindLabel,
  listSources,
  passageHref,
  passageRange,
  removeSource,
  sourceHref,
  sourceKey,
  sourcesKey,
  splitAtPassage,
  type SourceRead,
} from "./stacks-api";

const SOURCE: SourceRead = {
  id: "s1",
  workspace_id: "w1",
  kind: "text",
  title: "Notes",
  text: "Hello",
  chunk_count: 1,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};

describe("stacks-api", () => {
  it("encodes ids in the source's address", () => {
    expect(sourceHref("s1")).toBe("/stacks/s1");
    expect(sourceHref("a/b?c")).toBe("/stacks/a%2Fb%3Fc");
    expect(sourceKey("s1")).toEqual(["stacks-source", "s1"]);
  });

  it("names kinds the way the interface does", () => {
    expect(kindLabel("text")).toBe("Text");
    expect(kindLabel("pdf")).toBe("PDF");
    expect(kindLabel("repo")).toBe("repo");
  });

  it("reads one source", async () => {
    server.use(http.get("*/api/backend/stacks/s1", () => HttpResponse.json(SOURCE)));
    await expect(getSource("s1")).resolves.toEqual(SOURCE);
  });

  it("removes a source with DELETE", async () => {
    let method = "";
    server.use(
      http.delete("*/api/backend/stacks/s1", ({ request }) => {
        method = request.method;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await expect(removeSource("s1")).resolves.toBeUndefined();
    expect(method).toBe("DELETE");
  });

  it("asks to index a source again", async () => {
    server.use(
      http.post("*/api/backend/stacks/s1/index", () =>
        HttpResponse.json({ ...SOURCE, index_status: "pending" }, { status: 202 }),
      ),
    );
    await expect(indexSource("s1")).resolves.toMatchObject({ index_status: "pending" });
  });

  it("throws the API's status", async () => {
    server.use(http.get("*/api/backend/stacks/s1", () => HttpResponse.json({}, { status: 404 })));
    await expect(getSource("s1")).rejects.toMatchObject({ status: 404 });
    await expect(getSource("s1")).rejects.toBeInstanceOf(ApiError);
  });

  it("lists a workspace's sources under StacksHome's own query key", async () => {
    const summary = { id: "s1", title: "Notes", kind: "text", chunk_count: 1 };
    let url = "";
    server.use(
      http.get("*/api/backend/workspaces/:id/stacks", ({ request }) => {
        url = request.url;
        return HttpResponse.json([summary]);
      }),
    );
    await expect(listSources("w/1")).resolves.toEqual([summary]);
    expect(url).toContain("/workspaces/w%2F1/stacks");
    // StacksHome caches the same list under this key, so the two share it.
    expect(sourcesKey("w1")).toEqual(["stacks", "w1"]);
  });
});

const CHUNKED: SourceRead = {
  ...SOURCE,
  // An emoji is one code point but two UTF-16 units, so offsets must count code points.
  text: "🙂 Pages map to frames. The TLB caches translations.",
  chunk_count: 2,
  chunks: [
    { id: "c1", position: 0, start: 0, end: 22, content_hash: "h1" },
    { id: "c2", position: 1, start: 23, end: 51, content_hash: "h2" },
  ],
};

describe("passage links", () => {
  it("passageHref encodes ids, drops repeats and keeps 20", () => {
    expect(passageHref("s 1", ["c/1", "c2", "c/1"])).toBe("/stacks/s%201?chunks=c%2F1,c2");
    const many = Array.from({ length: 25 }, (_, i) => `c${i}`);
    const href = passageHref("s1", many);
    expect(href.split("=")[1].split(",")).toEqual(many.slice(0, 20));
  });

  it("passageHref without chunks is the source's own address", () => {
    expect(passageHref("s1", [])).toBe("/stacks/s1");
  });

  it("reads chunk ids back from the address, the same way", () => {
    expect(chunkIdsFromParam(null)).toEqual([]);
    expect(chunkIdsFromParam("")).toEqual([]);
    expect(chunkIdsFromParam("c1, c2,,c1")).toEqual(["c1", "c2"]);
    const many = Array.from({ length: 25 }, (_, i) => `c${i}`).join(",");
    expect(chunkIdsFromParam(many)).toHaveLength(20);
  });

  it("passageRange spans first to last found chunk", () => {
    expect(passageRange(CHUNKED, ["c2", "c1"])).toEqual({ start: 0, end: 51, missing: false });
    expect(passageRange(CHUNKED, ["c2"])).toEqual({ start: 23, end: 51, missing: false });
  });

  it("passageRange marks missing chunks", () => {
    expect(passageRange(CHUNKED, ["c1", "gone"])).toEqual({ start: 0, end: 22, missing: true });
  });

  it("passageRange is null when no chunk is found or none are asked for", () => {
    expect(passageRange(CHUNKED, ["gone"])).toBeNull();
    expect(passageRange(CHUNKED, [])).toBeNull();
    expect(passageRange({ ...CHUNKED, chunks: undefined }, ["c1"])).toBeNull();
  });

  it("passageRange counts code points (an emoji before the chunk)", () => {
    const range = passageRange(CHUNKED, ["c2"]);
    if (!range) throw new Error("no range");
    const [before, passage, after] = splitAtPassage(CHUNKED.text, range);
    expect(passage).toBe("The TLB caches translations.");
    expect(before).toBe("🙂 Pages map to frames. ");
    expect(after).toBe("");
  });

  it("splitAtPassage keeps a range past the text inside it", () => {
    expect(splitAtPassage("abc", { start: 1, end: 9 })).toEqual(["a", "bc", ""]);
  });
});
