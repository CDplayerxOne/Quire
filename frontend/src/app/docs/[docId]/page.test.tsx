import { headers } from "next/headers";
import { describe, expect, it, vi } from "vitest";

import DocPage from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  useRouter: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

describe("/docs/[docId]", () => {
  it("sends signed-out visitors to sign in and back to the doc", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
    await expect(
      DocPage({ params: Promise.resolve({ docId: "d1" }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_REDIRECT /sign-in?callbackURL=%2Fdocs%2Fd1");
  });
});
