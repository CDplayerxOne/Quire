import "server-only";

/**
 * Forwards a browser request for `/api/backend/<path>` to the FastAPI backend
 * as the signed-in user. The browser never sees the API token or the backend's
 * address: the token is minted here, per request, and only a short list of
 * headers crosses in either direction.
 */

export type ProxyDeps = {
  /** A fresh API token for the signed-in user, or null when signed out. */
  getToken: () => Promise<string | null>;
  fetch: typeof fetch;
  /** The backend's base URL (`API_URL`). */
  baseUrl: string;
};

// Only the Quire API. Legacy RE:ZERO routes (files, chats, messages) stay out of reach.
const ALLOWED_ROOTS = new Set(["me", "workspaces", "docs", "stacks", "compose"]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const REQUEST_HEADERS = ["content-type", "accept"];
const NO_BODY_STATUSES = new Set([204, 205, 304]);
const TIMEOUT_MS = 30_000;
// The doc's streams (Compose, Ask and the doc build) can run for minutes while
// Claude writes; they send progress and keep-alives meanwhile. Only those
// exact paths get the long limit.
const STREAM_TIMEOUT_MS = 15 * 60_000;

const SIGNED_OUT = "Your session ended. Sign in again.";
const UNREACHABLE = "Couldn't reach Quire's server. Try again.";
const CROSS_SITE = "This request didn't come from Quire, so it wasn't sent.";

// Every answer is served from Quire's own origin, so it must never act as a
// page there (FastAPI's Swagger UI lives at /docs, under an allowed root) and
// never be cached, since it's one user's data.
const INERT_HEADERS = {
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

// Sent with an event stream so nothing between here and the browser holds it
// back: no-transform stops Next's compression from buffering it, and
// X-Accel-Buffering stops nginx-style proxies from doing the same.
const EVENT_STREAM_HEADERS = {
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
};

function detail(status: number, message: string): Response {
  return Response.json({ detail: message }, { status, headers: INERT_HEADERS });
}

/**
 * True when a browser sent this from another site (cross-site request
 * forgery). Writes must come from Quire's own pages: Sec-Fetch-Site says so in
 * current browsers; older ones send Origin, which must match the host. A
 * client that sends neither isn't a browser acting for someone else.
 */
function isCrossSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin";

  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

/** Next.js hands over decoded segments, so a `%2F` arrives here as `/`. */
function isSafeSegment(segment: string): boolean {
  return segment !== "" && segment !== "." && segment !== ".." && !/[/\\]/.test(segment);
}

/**
 * Exactly one of the routes that stream for minutes, sent with POST:
 * `docs/<id>/compose/stream`, `docs/<id>/ask/stream` and
 * `workspaces/<id>/docs/build/stream`. The backend serves no other method
 * there, so nothing else needs the long limit.
 */
function isLongStream(method: string, segments: string[]): boolean {
  if (method !== "POST") return false;
  const [root, , a, b, c] = segments;
  if (root === "docs" && segments.length === 4) {
    return (a === "compose" || a === "ask") && b === "stream";
  }
  if (root === "workspaces" && segments.length === 5) {
    return a === "docs" && b === "build" && c === "stream";
  }
  return false;
}

/**
 * The forwarded request's lifetime: it's aborted when the time limit runs out
 * (which covers reading the body too) or when the browser goes away, so the
 * backend isn't left writing to nobody. `release` stops both once the answer
 * has been passed on in full.
 */
function upstreamLifetime(request: Request, limitMs: number) {
  const controller = new AbortController();
  // setTimeout rather than AbortSignal.timeout, so it can be cleared.
  const timer = setTimeout(
    () => controller.abort(new DOMException("The backend took too long.", "TimeoutError")),
    limitMs,
  );
  const onLeave = () => controller.abort(request.signal.reason);
  request.signal.addEventListener("abort", onLeave, { once: true });
  if (request.signal.aborted) onLeave();

  const release = () => {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", onLeave);
  };
  return { signal: controller.signal, release, abort: () => controller.abort() };
}

type Lifetime = ReturnType<typeof upstreamLifetime>;

/**
 * Hands the backend's chunks on one at a time, as the browser reads them
 * (nothing is buffered). When the body ends or fails, the time limit is
 * cleared; when the browser stops reading, the backend request is stopped.
 */
function passThrough(source: ReadableStream<Uint8Array>, lifetime: Lifetime) {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            lifetime.release();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch (error) {
          lifetime.release();
          controller.error(error);
        }
      },
      async cancel(reason) {
        lifetime.release();
        // Cancel the read before aborting: fetch errors its body on abort, and
        // cancelling an errored body would reject the browser side's cancel.
        const cancelled = reader.cancel(reason).catch(() => undefined);
        lifetime.abort();
        await cancelled;
      },
    },
    { highWaterMark: 0 },
  );
}

function targetUrl(request: Request, segments: string[], baseUrl: string): URL | null {
  if (!ALLOWED_ROOTS.has(segments[0] ?? "")) return null;
  if (!segments.every(isSafeSegment)) return null;

  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const target = new URL(segments.map(encodeURIComponent).join("/"), base);
  // Belt and braces: whatever the path, the request goes nowhere but the backend.
  if (target.origin !== base.origin) return null;
  target.search = new URL(request.url).search;
  return target;
}

export async function proxyToBackend(
  request: Request,
  segments: string[],
  deps: ProxyDeps,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (!METHODS.has(method)) return detail(405, "Method not allowed");
  if (method !== "GET" && isCrossSite(request)) return detail(403, CROSS_SITE);

  const target = targetUrl(request, segments, deps.baseUrl);
  if (!target) return detail(404, "Not found");

  const token = await deps.getToken();
  if (!token) return detail(401, SIGNED_OUT);

  const headers = new Headers({ authorization: `Bearer ${token}` });
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  let body: ArrayBuffer | undefined;
  if (method !== "GET") {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 0) body = bytes;
  }

  const lifetime = upstreamLifetime(
    request,
    isLongStream(method, segments) ? STREAM_TIMEOUT_MS : TIMEOUT_MS,
  );

  let upstream: Response;
  try {
    upstream = await deps.fetch(target, {
      method,
      headers,
      body,
      cache: "no-store",
      // A redirect would send the token wherever the backend pointed: refuse it.
      redirect: "error",
      signal: lifetime.signal,
    });
  } catch {
    lifetime.release();
    return detail(502, UNREACHABLE);
  }

  // Pass the body through as a stream; drop every header but the content type
  // (no Set-Cookie from the backend reaches the browser).
  const responseHeaders = new Headers(INERT_HEADERS);
  const contentType = upstream.headers.get("content-type");
  if (contentType) responseHeaders.set("content-type", contentType);
  if (contentType?.toLowerCase().startsWith("text/event-stream")) {
    for (const [name, value] of Object.entries(EVENT_STREAM_HEADERS)) {
      responseHeaders.set(name, value);
    }
  }

  if (NO_BODY_STATUSES.has(upstream.status) || !upstream.body) {
    lifetime.release();
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }

  const passed = passThrough(upstream.body, lifetime);
  return new Response(passed, { status: upstream.status, headers: responseHeaders });
}
