import { afterEach, describe, expect, it, vi } from "vitest";

describe("authClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("reads the JWKS with a GET to /api/auth/jwks", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ keys: [] }));
    // The client keeps the fetch it finds when it's created, so stub first.
    vi.stubGlobal("fetch", fetchMock);
    const { authClient } = await import("./auth-client");
    await authClient.jwks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    const request = new Request(input, init);
    expect(new URL(request.url).pathname).toBe("/api/auth/jwks");
    expect(request.method).toBe("GET");
  });

  it("signs in by username with a POST to /api/auth/sign-in/username", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ token: "t", user: {} }));
    vi.stubGlobal("fetch", fetchMock);
    const { authClient } = await import("./auth-client");
    await authClient.signIn.username({ username: "ada_l", password: "correct horse" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    const request = new Request(input, init);
    expect(new URL(request.url).pathname).toBe("/api/auth/sign-in/username");
    expect(request.method).toBe("POST");
    expect(await request.json()).toEqual({ username: "ada_l", password: "correct horse" });
  });
});
