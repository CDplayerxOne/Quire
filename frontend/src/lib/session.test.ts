// @vitest-environment node
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuth } from "@/lib/auth";

import { getApiToken, getSession, requireSession } from "./session";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

const SESSION = { session: { id: "s1" }, user: { id: "u1", name: "Ada" } };

function requestHeaders(cookie?: string) {
  const h = new Headers(cookie ? { cookie } : {});
  vi.mocked(headers).mockResolvedValue(h as Awaited<ReturnType<typeof headers>>);
  return h;
}

function authReturning(session: typeof SESSION | null) {
  const getSessionApi = vi.fn().mockResolvedValue(session);
  vi.mocked(getAuth).mockReturnValue({ api: { getSession: getSessionApi } } as never);
  return getSessionApi;
}

beforeEach(() => {
  vi.mocked(getAuth).mockReset();
  vi.mocked(redirect).mockClear();
});

describe("getSession", () => {
  it("returns null without creating the auth instance when there's no session cookie", async () => {
    requestHeaders("theme=dark");
    expect(await getSession()).toBeNull();
    expect(getAuth).not.toHaveBeenCalled();
  });

  it.each(["better-auth.session_token=abc", "__Secure-better-auth.session_token=abc"])(
    "asks Better Auth with the request headers when %s is sent",
    async (cookie) => {
      const h = requestHeaders(cookie);
      const api = authReturning(SESSION);
      expect(await getSession()).toEqual(SESSION);
      expect(api).toHaveBeenCalledWith({ headers: h });
    },
  );

  it("returns null when Better Auth doesn't recognise the cookie", async () => {
    requestHeaders("better-auth.session_token=expired");
    authReturning(null);
    expect(await getSession()).toBeNull();
  });
});

describe("requireSession", () => {
  it("returns the session when signed in", async () => {
    requestHeaders("better-auth.session_token=abc");
    authReturning(SESSION);
    expect(await requireSession("/dashboard")).toEqual(SESSION);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign-in with where they were going", async () => {
    requestHeaders();
    await expect(requireSession("/w/1/docs?tab=2")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/sign-in?callbackURL=%2Fw%2F1%2Fdocs%3Ftab%3D2");
  });

  it("drops a callback that leaves the site", async () => {
    requestHeaders();
    await expect(requireSession("https://evil.example")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/sign-in?callbackURL=%2F");
  });
});

describe("getApiToken", () => {
  function authTokens(getToken: ReturnType<typeof vi.fn>) {
    vi.mocked(getAuth).mockReturnValue({ api: { getToken } } as never);
  }

  it("returns null without creating the auth instance when there's no session cookie", async () => {
    requestHeaders();
    expect(await getApiToken()).toBeNull();
    expect(getAuth).not.toHaveBeenCalled();
  });

  it("asks Better Auth for a token with the request headers", async () => {
    const h = requestHeaders("better-auth.session_token=abc");
    const getToken = vi.fn().mockResolvedValue({ token: "header.payload.signature" });
    authTokens(getToken);
    expect(await getApiToken()).toBe("header.payload.signature");
    expect(getToken).toHaveBeenCalledWith({ headers: h });
  });

  it("returns null when the session has ended", async () => {
    requestHeaders("better-auth.session_token=expired");
    authTokens(vi.fn().mockRejectedValue(new APIError("UNAUTHORIZED")));
    expect(await getApiToken()).toBeNull();
  });

  it("lets other failures through", async () => {
    requestHeaders("better-auth.session_token=abc");
    authTokens(vi.fn().mockRejectedValue(new Error("database is down")));
    await expect(getApiToken()).rejects.toThrow("database is down");
  });
});
