import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { server } from "@/test/msw";

import { streamCompose, type ComposeResult } from "./compose-api";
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
