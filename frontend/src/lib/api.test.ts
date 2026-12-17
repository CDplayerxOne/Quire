import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";

import { ApiError, apiFetch } from "./api";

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
