import { proxyToBackend } from "@/lib/backend-proxy";
import { getApiToken } from "@/lib/session";

// The browser calls FastAPI through here, same-origin: the server adds a fresh
// token for the signed-in user, so no token or backend address reaches page JS.
async function handle(request: Request, context: RouteContext<"/api/backend/[...path]">) {
  const { path } = await context.params;
  return proxyToBackend(request, path, {
    getToken: getApiToken,
    fetch,
    // Read per request, so building the app needs no API_URL.
    baseUrl: process.env.API_URL || "http://localhost:8000",
  });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
