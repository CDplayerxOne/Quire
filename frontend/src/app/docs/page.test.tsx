import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DocsPage from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  useRouter: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

beforeEach(() => {
  // No session cookie: signed out.
  vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
});

describe("/docs", () => {
  it("sends signed-out visitors to sign in and back to the docs", async () => {
    await expect(DocsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?callbackURL=%2Fdocs",
    );
  });

  it("keeps the workspace in the way back", async () => {
    await expect(DocsPage({ searchParams: Promise.resolve({ workspace: "w1" }) })).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?callbackURL=%2Fdocs%3Fworkspace%3Dw1",
    );
    expect(redirect).toHaveBeenCalledTimes(1);
  });
});
