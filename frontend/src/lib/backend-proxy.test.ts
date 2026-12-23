// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { proxyToBackend, type ProxyDeps } from "./backend-proxy";

const API = "http://api.internal:8000";

function setup(overrides: Partial<ProxyDeps> = {}) {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  let calls = 0;
  const getToken = vi.fn(async () => `token-${++calls}`);
  const deps: ProxyDeps = { getToken, fetch: fetchMock, baseUrl: API, ...overrides };
  return { deps, fetchMock, getToken };
}

function browserRequest(path: string, init: RequestInit = {}) {
  return new Request(`http://localhost:3000/api/backend${path}`, init);
}

function forwarded(fetchMock: ReturnType<typeof setup>["fetchMock"], call = 0) {
  const [input, init] = fetchMock.mock.calls[call];
  return { url: String(input), init: init ?? {}, headers: new Headers(init?.headers) };
}

describe("proxyToBackend", () => {
  it("forwards to API_URL with a fresh bearer token", async () => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const { url, init, headers } = forwarded(fetchMock);
    expect(url).toBe(`${API}/me`);
    expect(init.method).toBe("GET");
    expect(headers.get("authorization")).toBe("Bearer token-1");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks for a new token on every request", async () => {
    const { deps, fetchMock, getToken } = setup();
    await proxyToBackend(browserRequest("/me"), ["me"], deps);
    await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(getToken).toHaveBeenCalledTimes(2);
    expect(forwarded(fetchMock, 0).headers.get("authorization")).toBe("Bearer token-1");
    expect(forwarded(fetchMock, 1).headers.get("authorization")).toBe("Bearer token-2");
  });

  it("answers 401 and calls nothing when signed out", async () => {
    const { deps, fetchMock } = setup({ getToken: vi.fn(async () => null) });
    const response = await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ detail: "Your session ended. Sign in again." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["PUT", "PATCH", "POST", "DELETE"])(
    "forwards the method, JSON body and query string (%s)",
    async (method) => {
      const { deps, fetchMock } = setup();
      const body = JSON.stringify({ title: "Notes", revision: 3 });
      await proxyToBackend(
        browserRequest("/docs/abc?include=blocks&x=1%202", {
          method,
          body,
          headers: { "content-type": "application/json", accept: "application/json" },
        }),
        ["docs", "abc"],
        deps,
      );

      const { url, init, headers } = forwarded(fetchMock);
      expect(url).toBe(`${API}/docs/abc?include=blocks&x=1%202`);
      expect(init.method).toBe(method);
      expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(body);
      expect(headers.get("content-type")).toBe("application/json");
      expect(headers.get("accept")).toBe("application/json");
    },
  );

  it("sends no body with a GET or an empty DELETE", async () => {
    const { deps, fetchMock } = setup();
    await proxyToBackend(browserRequest("/me"), ["me"], deps);
    await proxyToBackend(
      browserRequest("/me/api-keys/anthropic", { method: "DELETE" }),
      ["me", "api-keys", "anthropic"],
      deps,
    );

    expect(forwarded(fetchMock, 0).init.body).toBeUndefined();
    expect(forwarded(fetchMock, 1).init.body).toBeUndefined();
    expect(forwarded(fetchMock, 1).url).toBe(`${API}/me/api-keys/anthropic`);
  });

  it("never forwards the browser's cookie or authorization", async () => {
    const { deps, fetchMock } = setup();
    await proxyToBackend(
      browserRequest("/me", {
        headers: {
          cookie: "better-auth.session_token=secret",
          authorization: "Bearer from-the-browser",
          "x-forwarded-for": "1.2.3.4",
          "x-custom": "nope",
        },
      }),
      ["me"],
      deps,
    );

    const { headers } = forwarded(fetchMock);
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("authorization")).toBe("Bearer token-1");
    expect([...headers.keys()].sort()).toEqual(["authorization"]);
  });

  it("drops Set-Cookie from the response and keeps the content type", async () => {
    const { deps } = setup({
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response('{"id":"w1"}', {
            status: 201,
            headers: {
              "content-type": "application/json",
              "set-cookie": "tracking=1",
              "x-internal": "secret",
            },
          }),
      ),
    });
    const response = await proxyToBackend(
      browserRequest("/workspaces", { method: "POST", body: '{"name":"Home"}' }),
      ["workspaces"],
      deps,
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-internal")).toBeNull();
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe('{"id":"w1"}');
  });

  it("passes 204 and error statuses through", async () => {
    const replies = [
      new Response(null, { status: 204 }),
      Response.json({ detail: "This doc changed since you opened it." }, { status: 409 }),
      Response.json({ detail: "Not found" }, { status: 404 }),
    ];
    const { deps } = setup({ fetch: vi.fn<typeof fetch>(async () => replies.shift()!) });

    const noContent = await proxyToBackend(
      browserRequest("/docs/abc", { method: "DELETE" }),
      ["docs", "abc"],
      deps,
    );
    expect(noContent.status).toBe(204);
    expect(noContent.body).toBeNull();

    const conflict = await proxyToBackend(
      browserRequest("/docs/abc", { method: "PATCH", body: "{}" }),
      ["docs", "abc"],
      deps,
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ detail: "This doc changed since you opened it." });

    const missing = await proxyToBackend(browserRequest("/docs/x"), ["docs", "x"], deps);
    expect(missing.status).toBe(404);
  });

  it.each([
    [["files", "get", "1"]],
    [["messages"]],
    [["chats", "1"]],
    [["health"]],
    [[]],
  ])("refuses paths outside me, workspaces, docs, stacks and compose: %j", async (segments) => {
    const { deps, fetchMock, getToken } = setup();
    const response = await proxyToBackend(
      browserRequest(`/${segments.join("/")}`),
      segments,
      deps,
    );

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it.each(["GET", "POST", "DELETE"])("forwards %s to a Stacks source", async (method) => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(
      browserRequest("/stacks/s1", { method }),
      ["stacks", "s1"],
      deps,
    );

    expect(response.status).toBe(200);
    expect(forwarded(fetchMock).url).toBe(`${API}/stacks/s1`);
    expect(forwarded(fetchMock).init.method).toBe(method);
  });

  it.each([
    [["docs", ".."]],
    [["docs", "."]],
    [["docs", "..", "files"]],
    [["docs", ""]],
    [["docs", "a/../../files"]],
    [["docs", "a\\b"]],
    [["me", "x", ".."]],
    [["stacks", "..", "files"]],
    [["stacks", "s1/../../chats"]],
    [["compose", "..", "files"]],
    [["compose", "sessions", ".."]],
  ])("refuses dot segments and encoded slashes: %j", async (segments) => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(browserRequest("/docs/x"), segments, deps);

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-encodes each segment", async () => {
    const { deps, fetchMock } = setup();
    await proxyToBackend(browserRequest("/docs/a%20b"), ["docs", "a b?#"], deps);

    expect(forwarded(fetchMock).url).toBe(`${API}/docs/a%20b%3F%23`);
  });

  it("refuses methods it doesn't proxy", async () => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(
      browserRequest("/me", { method: "OPTIONS" }),
      ["me"],
      deps,
    );

    expect(response.status).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another site", { "sec-fetch-site": "cross-site" }],
    ["a sibling subdomain", { "sec-fetch-site": "same-site" }],
    ["an origin other than this host", { origin: "https://evil.example", host: "localhost:3000" }],
    ["a malformed origin", { origin: "null", host: "localhost:3000" }],
  ])("refuses a write sent from %s", async (_from, headers) => {
    const { deps, fetchMock, getToken } = setup();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await proxyToBackend(
        browserRequest("/workspaces", { method, body: '{"name":"Home"}', headers }),
        ["workspaces"],
        deps,
      );
      expect(response.status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it.each([
    ["Quire's own pages", { "sec-fetch-site": "same-origin", origin: "http://localhost:3000" }],
    ["a browser without Sec-Fetch-Site, same host", { origin: "https://quire.example", host: "quire.example" }],
    ["behind a proxy that sets X-Forwarded-Host", { origin: "https://quire.example", host: "10.0.0.5:3000", "x-forwarded-host": "quire.example" }],
    ["a client that sends no origin at all", {}],
  ])("accepts a write from %s", async (_from, headers) => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(
      browserRequest("/workspaces", { method: "POST", body: '{"name":"Home"}', headers }),
      ["workspaces"],
      deps,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("still serves a GET reached by following a link from another site", async () => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(
      browserRequest("/me", { headers: { "sec-fetch-site": "cross-site" } }),
      ["me"],
      deps,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("serves backend responses inert and uncached on Quire's origin", async () => {
    // FastAPI's own Swagger page lives at /docs, under an allowed root: it must
    // never run scripts (or be cached) as if it were one of Quire's pages.
    const { deps } = setup({
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response("<script src=https://cdn.example/x.js></script>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
      ),
    });
    const response = await proxyToBackend(browserRequest("/docs"), ["docs"], deps);

    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("doesn't follow a redirect from the backend", async () => {
    // Mirrors fetch: with redirect "error" a 3xx rejects; otherwise it's followed.
    const { deps } = setup({
      fetch: vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.redirect === "error") throw new TypeError("fetch failed: unexpected redirect");
        return Response.json({ from: "wherever the redirect pointed" });
      }),
    });
    const response = await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: "Couldn't reach Quire's server. Try again." });
  });

  it("answers 502 with a plain message when the backend is down", async () => {
    const { deps } = setup({
      fetch: vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    const response = await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: "Couldn't reach Quire's server. Try again." });
  });

  it("answers 502 when the backend takes too long", async () => {
    const { deps } = setup({
      fetch: vi.fn<typeof fetch>(async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      }),
    });
    const response = await proxyToBackend(browserRequest("/me"), ["me"], deps);

    expect(response.status).toBe(502);
  });

  it.each([
    ["GET", "/compose/sessions/x", ["compose", "sessions", "x"]],
    ["POST", "/compose/changes/x/accept", ["compose", "changes", "x", "accept"]],
  ])("forwards the compose routes (%s %s)", async (method, path, segments) => {
    const { deps, fetchMock } = setup();
    const response = await proxyToBackend(
      browserRequest(path, {
        method,
        body: method === "POST" ? '{"revision":2}' : undefined,
        headers: { "sec-fetch-site": "same-origin" },
      }),
      segments,
      deps,
    );

    expect(response.status).toBe(200);
    expect(forwarded(fetchMock).url).toBe(`${API}${path}`);
    expect(forwarded(fetchMock).init.method).toBe(method);
  });
});
