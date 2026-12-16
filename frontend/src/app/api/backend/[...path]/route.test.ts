// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { getApiToken } from "@/lib/session";

vi.mock("@/lib/session", () => ({ getApiToken: vi.fn() }));

function context(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("/api/backend route", () => {
  it("forwards each method to API_URL with the signed-in user's token", async () => {
    vi.stubEnv("API_URL", "http://api.test:9000");
    vi.mocked(getApiToken).mockResolvedValue("tok");
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ id: "d1" }));
    vi.stubGlobal("fetch", fetchMock);
    const route = await import("./route");

    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const request = new Request("http://localhost:3000/api/backend/docs/d1", {
        method,
        body: method === "GET" ? undefined : "{}",
      });
      const response = await route[method](request, context(["docs", "d1"]));
      expect(response.status).toBe(200);
    }

    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const [input, init] of fetchMock.mock.calls) {
      expect(String(input)).toBe("http://api.test:9000/docs/d1");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
    }
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
    ]);
  });

  it("uses http://localhost:8000 when API_URL isn't set", async () => {
    vi.stubEnv("API_URL", "");
    vi.mocked(getApiToken).mockResolvedValue("tok");
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("./route");

    await GET(new Request("http://localhost:3000/api/backend/me"), context(["me"]));

    expect(String(fetchMock.mock.calls[0][0])).toBe("http://localhost:8000/me");
  });
});
