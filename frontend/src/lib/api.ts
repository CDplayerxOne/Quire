/**
 * The browser's client for the Quire API. Requests go same-origin to
 * `/api/backend/…`, where the Next.js server adds the signed-in user's token
 * and forwards them to FastAPI (see `backend-proxy.ts`).
 */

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
 * Calls the API at `path` (for example `/docs/<id>`) and returns the parsed
 * JSON, or undefined for 204. Throws ApiError for an error status or a network
 * failure; an abort is rethrown as it is.
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { method = "GET", json, signal } = options;
  const headers = new Headers({ accept: "application/json" });
  if (json !== undefined) headers.set("content-type", "application/json");

  let response: Response;
  try {
    response = await fetch(new URL(`/api/backend${path}`, window.location.origin), {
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
