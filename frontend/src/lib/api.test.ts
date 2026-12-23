import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";

import { ApiError, apiEventStream, apiFetch } from "./api";

describe("apiFetch", () => {
  it("calls the same-origin proxy and returns parsed JSON", async () => {
    let url = "";
    server.use(
      http.get("*/api/backend/workspaces", ({ request }) => {
        url = request.url;
        return HttpResponse.json([{ public_id: "w1", name: "Home" }]);
      }),
    );

    const workspaces = await apiFetch<{ public_id: string; name: string }[]>("/workspaces");

    expect(workspaces).toEqual([{ public_id: "w1", name: "Home" }]);
    expect(url).toBe(`${window.location.origin}/api/backend/workspaces`);
  });

  it("sends JSON with a content type", async () => {
    let received: { method: string; contentType: string | null; body: unknown } | undefined;
    server.use(
      http.patch("*/api/backend/docs/d1", async ({ request }) => {
        received = {
          method: request.method,
          contentType: request.headers.get("content-type"),
          body: await request.json(),
        };
        return HttpResponse.json({ id: "d1", revision: 4 });
      }),
    );

    const doc = await apiFetch("/docs/d1", { method: "PATCH", json: { title: "Notes", revision: 3 } });

    expect(doc).toEqual({ id: "d1", revision: 4 });
    expect(received).toEqual({
      method: "PATCH",
      contentType: "application/json",
      body: { title: "Notes", revision: 3 },
    });
  });

  it("returns undefined for 204", async () => {
    server.use(
      http.delete("*/api/backend/me/api-keys/anthropic", () => new HttpResponse(null, { status: 204 })),
    );

    await expect(apiFetch("/me/api-keys/anthropic", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("throws ApiError with the status and string detail", async () => {
    const message = "This doc changed since you opened it. Reload to see the latest version.";
    server.use(
      http.patch("*/api/backend/docs/d1", () =>
        HttpResponse.json({ detail: message }, { status: 409 }),
      ),
    );

    const error = await apiFetch("/docs/d1", { method: "PATCH", json: {} }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, detail: message, message });
  });

  it("gives a null detail when FastAPI sends a validation list", async () => {
    server.use(
      http.post("*/api/backend/workspaces", () =>
        HttpResponse.json(
          { detail: [{ loc: ["body", "name"], msg: "Field required", type: "missing" }] },
          { status: 422 },
        ),
      ),
    );

    const error = await apiFetch("/workspaces", { method: "POST", json: {} }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, detail: null });
  });

  it("gives a null detail when the error body isn't JSON", async () => {
    server.use(
      http.get("*/api/backend/me", () => new HttpResponse("Bad gateway", { status: 502 })),
    );

    await expect(apiFetch("/me")).rejects.toMatchObject({ status: 502, detail: null });
  });

  it("reports a network failure as status 0", async () => {
    server.use(http.get("*/api/backend/me", () => HttpResponse.error()));

    const error = await apiFetch("/me").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, detail: null });
  });

  it("lets an abort through as an abort, not an ApiError", async () => {
    server.use(http.get("*/api/backend/me", () => HttpResponse.json({})));
    const controller = new AbortController();
    controller.abort();

    const error = await apiFetch("/me", { signal: controller.signal }).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toHaveProperty("name", "AbortError");
  });

  it.each([
    ["/docs/../../auth/sign-out"],
    ["/docs/%2e%2e/%2E%2E/auth/token"],
    ["/docs/x/..\\..\\..\\auth\\sign-out"],
    ["docs"],
    ["@evil.example/me"],
  ])("refuses a path that leaves /api/backend, without sending it: %s", async (path) => {
    const sent: string[] = [];
    const record = ({ request }: { request: Request }) => {
      sent.push(request.url);
    };
    server.events.on("request:start", record);
    try {
      const error = await apiFetch(path, { method: "POST", json: {} }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TypeError);
      expect(error).not.toBeInstanceOf(ApiError);
      expect(sent).toEqual([]);
    } finally {
      server.events.removeListener("request:start", record);
    }
  });
});

function eventBody() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    sendBytes: (bytes: Uint8Array) => controller.enqueue(bytes),
    end: () => controller.close(),
  };
}

describe("apiEventStream", () => {
  it("posts JSON and reads events as they arrive", async () => {
    const body = eventBody();
    let received: { accept: string | null; contentType: string | null; json: unknown } | undefined;
    server.use(
      http.post("*/api/backend/docs/d1/compose/stream", async ({ request }) => {
        received = {
          accept: request.headers.get("accept"),
          contentType: request.headers.get("content-type"),
          json: await request.json(),
        };
        return new HttpResponse(body.stream, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    const events: { event: string; data: string }[] = [];

    const done = apiEventStream("/docs/d1/compose/stream", { json: { prompt: "Hi" } }, (event) =>
      events.push(event),
    );
    // The first event is handed over before the stream has ended.
    body.send('event: progress\ndata: {"step":"reading"}\n\n');
    await vi.waitFor(() => expect(events).toEqual([{ event: "progress", data: '{"step":"reading"}' }]));
    // Multi-byte characters split across chunks still decode.
    const bytes = new TextEncoder().encode("event: done\ndata: café\n\n");
    const cut = bytes.indexOf(0xc3) + 1;
    body.sendBytes(bytes.slice(0, cut));
    body.sendBytes(bytes.slice(cut));
    body.end();
    await done;

    expect(events).toEqual([
      { event: "progress", data: '{"step":"reading"}' },
      { event: "done", data: "café" },
    ]);
    expect(received).toEqual({
      accept: "text/event-stream",
      contentType: "application/json",
      json: { prompt: "Hi" },
    });
  });

  it("throws ApiError with the detail for an error status", async () => {
    server.use(
      http.post("*/api/backend/docs/d1/compose/stream", () =>
        HttpResponse.json({ detail: "Add your Claude API key in settings to use AI." }, { status: 409 }),
      ),
    );
    const onEvent = vi.fn();

    const error = await apiEventStream("/docs/d1/compose/stream", { json: {} }, onEvent).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, detail: "Add your Claude API key in settings to use AI." });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("throws ApiError 0 on a network failure", async () => {
    server.use(http.post("*/api/backend/docs/d1/compose/stream", () => HttpResponse.error()));

    const error = await apiEventStream("/docs/d1/compose/stream", { json: {} }, vi.fn()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, detail: null });
  });

  it("throws ApiError 0 when the body breaks off", async () => {
    const encoder = new TextEncoder();
    server.use(
      http.post("*/api/backend/docs/d1/compose/stream", () => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(encoder.encode('event: progress\ndata: {"step":"reading"}\n\n'));
            c.error(new TypeError("terminated"));
          },
        });
        return new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } });
      }),
    );

    const error = await apiEventStream("/docs/d1/compose/stream", { json: {} }, vi.fn()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, detail: null });
  });

  it("rethrows an abort", async () => {
    const body = eventBody();
    server.use(
      http.post("*/api/backend/docs/d1/compose/stream", () =>
        new HttpResponse(body.stream, { headers: { "content-type": "text/event-stream" } }),
      ),
    );
    const controller = new AbortController();
    const events: unknown[] = [];

    const done = apiEventStream(
      "/docs/d1/compose/stream",
      { json: {}, signal: controller.signal },
      (event) => events.push(event),
    ).catch((e: unknown) => e);
    body.send("data: one\n\n");
    await vi.waitFor(() => expect(events).toHaveLength(1));
    controller.abort();
    const error = await done;

    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toHaveProperty("name", "AbortError");
  });

  it.each([["/docs/../../auth/sign-out"], ["@evil.example/me"]])(
    "refuses a path outside /api/backend: %s",
    async (path) => {
      const sent: string[] = [];
      const record = ({ request }: { request: Request }) => {
        sent.push(request.url);
      };
      server.events.on("request:start", record);
      try {
        const error = await apiEventStream(path, { json: {} }, vi.fn()).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TypeError);
        expect(sent).toEqual([]);
      } finally {
        server.events.removeListener("request:start", record);
      }
    },
  );
});
