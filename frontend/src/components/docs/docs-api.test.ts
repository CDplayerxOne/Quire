import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import { server } from "@/test/msw";

import {
  createDoc,
  createWorkspace,
  docHref,
  docsHref,
  getDoc,
  listDocs,
  listWorkspaces,
  updateDoc,
  type Doc,
} from "./docs-api";

const DOC: Doc = {
  id: "d1",
  workspace_id: "w1",
  title: "Notes",
  revision: 3,
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T11:00:00Z",
  blocks: [{ id: "b1", type: "text", markdown: "Hello" }],
};

describe("docs-api", () => {
  it("lists workspaces by their public id, leaving out internal fields", async () => {
    server.use(
      http.get("*/api/backend/workspaces", () =>
        HttpResponse.json([
          { id: 7, public_id: "w1", user_id: 3, name: "Notes", created_at: "x", updated_at: "x" },
        ]),
      ),
    );
    expect(await listWorkspaces()).toEqual([{ id: "w1", name: "Notes" }]);
  });

  it("creates a workspace with its name", async () => {
    let body: unknown;
    server.use(
      http.post("*/api/backend/workspaces", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 8, public_id: "w2", user_id: 3, name: "Course" });
      }),
    );
    expect(await createWorkspace("Course")).toEqual({ id: "w2", name: "Course" });
    expect(body).toEqual({ name: "Course" });
  });

  it("lists, creates, reads and updates docs at their own paths", async () => {
    const seen: string[] = [];
    server.use(
      http.get("*/api/backend/workspaces/w1/docs", () => {
        seen.push("list");
        return HttpResponse.json([]);
      }),
      http.post("*/api/backend/workspaces/w1/docs", async ({ request }) => {
        seen.push(`create ${JSON.stringify(await request.json())}`);
        return HttpResponse.json(DOC, { status: 201 });
      }),
      http.get("*/api/backend/docs/d1", () => {
        seen.push("get");
        return HttpResponse.json(DOC);
      }),
      http.patch("*/api/backend/docs/d1", async ({ request }) => {
        seen.push(`patch ${JSON.stringify(await request.json())}`);
        return HttpResponse.json({ ...DOC, revision: 4 });
      }),
    );

    expect(await listDocs("w1")).toEqual([]);
    expect(await createDoc("w1", { title: "Notes", blocks: [] })).toEqual(DOC);
    expect(await getDoc("d1")).toEqual(DOC);
    const updated = await updateDoc("d1", { title: "Notes", blocks: DOC.blocks, revision: 3 });
    expect(updated.revision).toBe(4);
    expect(seen).toEqual([
      "list",
      'create {"title":"Notes","blocks":[]}',
      "get",
      `patch {"title":"Notes","blocks":${JSON.stringify(DOC.blocks)},"revision":3}`,
    ]);
  });

  it("encodes ids so they stay one path segment", async () => {
    server.use(
      http.get("*/api/backend/docs/:id", ({ request }) =>
        HttpResponse.json({ detail: `got ${new URL(request.url).pathname}` }, { status: 404 }),
      ),
    );
    const error = await getDoc("a/../b").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).detail).toBe("got /api/backend/docs/a%2F..%2Fb");
  });

  it("builds links with encoded ids", () => {
    expect(docsHref("w 1")).toBe("/docs?workspace=w%201");
    expect(docHref("d/1")).toBe("/docs/d%2F1");
  });
});
