import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import SignInPage from "./page";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));

async function renderPage(searchParams: Record<string, string | string[]>) {
  render(await SignInPage({ searchParams: Promise.resolve(searchParams) }));
}

describe("/sign-in", () => {
  it("signs in by default", async () => {
    await renderPage({});
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to Quire" })).toBeInTheDocument();
  });

  it("creates an account with ?mode=sign-up, keeping a safe callback", async () => {
    await renderPage({ mode: "sign-up", callbackURL: "/w/1" });
    expect(
      screen.getByRole("heading", { level: 1, name: "Create your Quire account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fw%2F1",
    );
  });

  it("drops a callback that leaves the site", async () => {
    await renderPage({ mode: "sign-up", callbackURL: "https://evil.example" });
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  });

  it("ignores repeated or unknown values", async () => {
    await renderPage({ mode: ["sign-up", "x"], callbackURL: ["/a", "/b"] });
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to Quire" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute(
      "href",
      "/sign-in?mode=sign-up",
    );
  });
});
