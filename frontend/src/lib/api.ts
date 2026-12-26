/**
 * The browser's client for the Quire API. Requests go same-origin to
 * `/api/backend/…`, where the Next.js server adds the signed-in user's token
 * and forwards them to FastAPI (see `backend-proxy.ts`).
 */

import { createSseParser, type SseEvent } from "./sse";

const API_PREFIX = "/api/backend";

/** A failed API call. `status` is 0 when the request never got an answer. */
export class ApiError extends Error {
  readonly status: number;
  /** FastAPI's `detail` when it's a plain message, which can be shown as-is; else null. */
  readonly detail: string | null;

  constructor(status: number, detail: string | null) {
    super(detail ?? (status === 0 ? "Network request failed" : `Request failed with status ${status}`));
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export type ApiFetchOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Sent as JSON with a JSON content type. */
  json?: unknown;
  signal?: AbortSignal;
};

async function readDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string") {
      return body.detail;
    }
  } catch {
    // Not JSON: nothing worth showing.
  }
  return null;
}

/**
 * The same-origin address of the API route `path`. A path built from
 * untrusted input (a doc id from the address bar, say) could climb out with
 * "..": refuse it with a TypeError rather than call another of Quire's
 * routes, like /api/auth, with the user's cookies.
 */
function apiUrl(path: string): URL {
  const url = new URL(`${API_PREFIX}${path}`, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith(`${API_PREFIX}/`)) {
    throw new TypeError(`API path must stay under ${API_PREFIX}/: ${path}`);
  }
  return url;
}

/**
 * Calls the API at `path` (for example `/docs/<id>`) and returns the parsed
 * JSON, or undefined for 204. Throws ApiError for an error status or a network
 * failure; an abort is rethrown as it is. Encode ids you put in `path` with
 * encodeURIComponent; a path that resolves outside `/api/backend/` throws a
 * TypeError before anything is sent.
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { method = "GET", json, signal } = options;
  const url = apiUrl(path);
  const headers = new Headers({ accept: "application/json" });
  if (json !== undefined) headers.set("content-type", "application/json");

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, null);
  }

  if (!response.ok) throw new ApiError(response.status, await readDetail(response));
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * POSTs `json` to the event-stream route at `path` and hands each server-sent
 * event to `onEvent` as it arrives. Resolves when the stream ends. Throws
 * ApiError for an error status (with its detail, as apiFetch does), and
 * ApiError(0) when the request fails or the stream breaks off; an abort is
 * rethrown as it is. The path is checked as apiFetch checks it.
 */
export async function apiEventStream(
  path: string,
  options: { json: unknown; signal?: AbortSignal },
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const { json, signal } = options;
  const url = apiUrl(path);
  const parser = createSseParser(onEvent);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      body: JSON.stringify(json),
      signal,
    });
    if (!response.ok) throw new ApiError(response.status, await readDetail(response));
    if (!response.body) return;
    // getReader and TextDecoder rather than TextDecoderStream, which jsdom lacks.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    // Not every fetch stops a body it has already started on abort: cancel
    // the reader too, so an abort always ends the loop.
    const stop = () => void reader.cancel().catch(() => undefined);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Nothing more reaches onEvent once the caller has aborted.
        signal?.throwIfAborted();
        parser.push(decoder.decode(value, { stream: true }));
      }
      signal?.throwIfAborted();
      parser.push(decoder.decode());
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  } catch (error) {
    if (error instanceof ApiError || signal?.aborted) throw error;
    throw new ApiError(0, null);
  }
}
