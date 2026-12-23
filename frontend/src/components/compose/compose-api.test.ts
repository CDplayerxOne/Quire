import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { server } from "@/test/msw";

import {
  acceptChange,
  getComposeSession,
  rejectChange,
  streamCompose,
  type ComposeResult,
} from "./compose-api";
import { composeEvents, COMPOSE_RESULT } from "@/test/compose-fixtures";

const STREAM = "*/api/backend/docs/d1/compose/stream";

function serveEvents(body: string, record?: (json: unknown) => void) {
  server.use(
    http.post(STREAM, async ({ request }) => {
      record?.(await request.json());
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
  );
}

describe("streamCompose", () => {
  it("reports progress and resolves with done", async () => {
    serveEvents(composeEvents());
    const onProgress = vi.fn();

    const result: ComposeResult = await streamCompose(
      "d1",
      { prompt: "Add a summary", source_ids: [] },
      { onProgress },
    );

    expect(result).toEqual(COMPOSE_RESULT);
    expect(onProgress.mock.calls.map(([p]) => p)).toEqual([
      { step: "reading" },
      { step: "thinking" },
      { step: "writing", changes: 0 },
      { step: "writing", changes: 1 },
      { step: "writing", changes: 2 },
    ]);
  });

  it("an error event rejects with ApiError 502 and its detail", async () => {
    serveEvents(
      'event: progress\ndata: {"step":"reading"}\n\n' +
        'event: error\ndata: {"detail":"Claude is busy right now. Try again in a minute."}\n\n',
    );

    const error = await streamCompose("d1", { prompt: "Hi", source_ids: [] }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 502,
      detail: "Claude is busy right now. Try again in a minute.",
    });
  });

  it("an error event without a usable detail rejects with a null detail", async () => {
    serveEvents("event: error\ndata: not json\n\n");

    await expect(streamCompose("d1", { prompt: "Hi", source_ids: [] })).rejects.toMatchObject({
      status: 502,
      detail: null,
    });
  });

  it("a stream that ends without done rejects with ApiError 0", async () => {
    serveEvents('event: progress\ndata: {"step":"reading"}\n\n: keep-alive\n\n');

    const error = await streamCompose("d1", { prompt: "Hi", source_ids: [] }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, detail: null });
  });

  it("ignores unknown events and malformed progress", async () => {
    const onProgress = vi.fn();
    serveEvents(
      "event: surprise\ndata: {}\n\n" +
        'event: progress\ndata: {"step":"dancing"}\n\n' +
        "event: progress\ndata: {oops\n\n" +
        'event: progress\ndata: {"step":"writing","changes":"two"}\n\n' +
        composeEvents(),
    );

    await expect(
      streamCompose("d1", { prompt: "Hi", source_ids: [] }, { onProgress }),
    ).resolves.toEqual(COMPOSE_RESULT);
    expect(onProgress.mock.calls[0]).toEqual([{ step: "reading" }]);
  });

  it("sends source_ids and session_id", async () => {
    let body: unknown;
    serveEvents(composeEvents(), (json) => {
      body = json;
    });

    await streamCompose("d1", {
      prompt: "Tighten it",
      source_ids: ["s1", "s2"],
      session_id: "cs1",
    });

    expect(body).toEqual({ prompt: "Tighten it", source_ids: ["s1", "s2"], session_id: "cs1" });
  });

  it("encodes the doc id in the path", async () => {
    let url = "";
    server.use(
      http.post("*/api/backend/docs/:id/compose/stream", ({ request }) => {
        url = request.url;
        return new HttpResponse(composeEvents(), {
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );

    await streamCompose("a/b", { prompt: "Hi", source_ids: [] }).catch(() => undefined);

    expect(url).toContain("/docs/a%2Fb/compose/stream");
  });
});

describe("deciding on a change", () => {
  const CHANGE = COMPOSE_RESULT.changes[0];
  const DOC = {
    id: "d1",
    workspace_id: "w1",
    title: "Virtual memory",
    revision: 4,
    created_at: "2026-12-15T10:00:00Z",
    updated_at: "2026-12-23T10:00:00Z",
    blocks: [{ id: "b1", type: "text", markdown: "# Paging" }],
  };

  it("acceptChange posts the revision and returns the doc and the change", async () => {
    let sent: unknown;
    server.use(
      http.post("*/api/backend/compose/changes/pc1/accept", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ doc: DOC, change: { ...CHANGE, status: "accepted" } });
      }),
    );

    const result = await acceptChange("pc1", 3);

    expect(sent).toEqual({ revision: 3 });
    expect(result.doc.revision).toBe(4);
    expect(result.change.status).toBe("accepted");
  });

  it("acceptChange rejects with the server's detail on a conflict", async () => {
    server.use(
      http.post("*/api/backend/compose/changes/pc1/accept", () =>
        HttpResponse.json(
          { detail: "This doc changed since you opened it. Reload to see the latest version." },
          { status: 409 },
        ),
      ),
    );

    await expect(acceptChange("pc1", 3)).rejects.toMatchObject({
      status: 409,
      detail: "This doc changed since you opened it. Reload to see the latest version.",
    });
  });

  it("rejectChange posts nothing else and returns the change", async () => {
    let body = "unread";
    server.use(
      http.post("*/api/backend/compose/changes/pc1/reject", async ({ request }) => {
        body = await request.text();
        return HttpResponse.json({ ...CHANGE, status: "rejected" });
      }),
    );

    const change = await rejectChange("pc1");

    expect(body).toBe("");
    expect(change.status).toBe("rejected");
  });

  it("getComposeSession reads the session and its changes", async () => {
    server.use(
      http.get("*/api/backend/compose/sessions/cs1", () =>
        HttpResponse.json({ session: COMPOSE_RESULT.session, changes: COMPOSE_RESULT.changes }),
      ),
    );

    const detail = await getComposeSession("cs1");

    expect(detail.session.id).toBe("cs1");
    expect(detail.changes).toHaveLength(2);
  });

  it("encodes ids into the path", async () => {
    let path = "";
    server.use(
      http.post("*/api/backend/compose/changes/:id/reject", ({ request }) => {
        path = new URL(request.url).pathname;
        return HttpResponse.json({ ...CHANGE, status: "rejected" });
      }),
    );

    await rejectChange("a/b");

    expect(path).toBe("/api/backend/compose/changes/a%2Fb/reject");
  });
});
