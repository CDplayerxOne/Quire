import { render, screen } from "@testing-library/react";
import { headers } from "next/headers";
import { describe, expect, it, vi } from "vitest";

import { requireSession, type Session } from "@/lib/session";

import StacksPage from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

describe("/stacks", () => {
  it("sends signed-out visitors to sign in and back to Stacks", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
    await expect(StacksPage()).rejects.toThrow("NEXT_REDIRECT /sign-in?callbackURL=%2Fstacks");
  });

  it("says Stacks isn't built yet and links back to the docs", async () => {
    const session = await import("@/lib/session");
    vi.spyOn(session, "requireSession").mockResolvedValue({} as Session);
    render(await StacksPage());
    expect(requireSession).toHaveBeenCalledWith("/stacks");
    expect(screen.getByRole("heading", { level: 1, name: "Stacks" })).toBeVisible();
    expect(
      screen.getByText("Stacks is where your sources will live. It isn't built yet."),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to docs" })).toHaveAttribute("href", "/docs");
  });
});
