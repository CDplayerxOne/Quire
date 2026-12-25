import { headers } from "next/headers";
import { describe, expect, it, vi } from "vitest";

import SourcePage from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  useRouter: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

describe("/stacks/[sourceId]", () => {
  it("sends signed-out visitors to sign in and back to the source", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
    await expect(SourcePage({ params: Promise.resolve({ sourceId: "s 1" }) })).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?callbackURL=%2Fstacks%2Fs%25201",
    );
  });
});
