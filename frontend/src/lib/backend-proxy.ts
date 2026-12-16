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
const ALLOWED_ROOTS = new Set(["me", "workspaces", "docs"]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const REQUEST_HEADERS = ["content-type", "accept"];
const NO_BODY_STATUSES = new Set([204, 205, 304]);
const TIMEOUT_MS = 30_000;

const SIGNED_OUT = "Your session ended. Sign in again.";
const UNREACHABLE = "Couldn't reach Quire's server. Try again.";

function detail(status: number, message: string): Response {
  return Response.json({ detail: message }, { status });
}

/** Next.js hands over decoded segments, so a `%2F` arrives here as `/`. */
function isSafeSegment(segment: string): boolean {
  return segment !== "" && segment !== "." && segment !== ".." && !/[/\\]/.test(segment);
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

  let upstream: Response;
  try {
    upstream = await deps.fetch(target, {
      method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return detail(502, UNREACHABLE);
  }

  // Pass the body through as a stream; drop every header but the content type
  // (no Set-Cookie from the backend reaches the browser).
  const responseHeaders = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) responseHeaders.set("content-type", contentType);
  return new Response(NO_BODY_STATUSES.has(upstream.status) ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
