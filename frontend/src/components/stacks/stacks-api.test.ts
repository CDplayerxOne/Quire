import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import { server } from "@/test/msw";

import {
  getSource,
  indexSource,
  kindLabel,
  listSources,
  removeSource,
  sourceHref,
  sourceKey,
  sourcesKey,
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

  it("lists a workspace's sources under the Stacks list's own query key", async () => {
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
