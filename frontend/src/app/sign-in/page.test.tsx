import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";

import { authClient } from "@/lib/auth-client";

import SignInPage, { generateMetadata } from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signIn: { social: vi.fn() } } }));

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

  it("gives Google the same callback as the form, even when it's repeated", async () => {
    const social = vi.mocked(authClient.signIn.social);
    social.mockReturnValue(new Promise(() => {}) as never);
    await renderPage({ callbackURL: ["/a", "/b"] });

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({ callbackURL: "/", errorCallbackURL: "/sign-in" }),
    );
  });

  it("explains an error Google sent back", async () => {
    await renderPage({ error: "account_not_linked" });
    expect(screen.getByRole("alert")).toHaveTextContent("There's already a Quire account");
  });

  it.each([
    [{}, "Sign in · Quire"],
    [{ mode: "sign-up" }, "Create an account · Quire"],
  ])("titles the page for its mode (%o)", async (searchParams, title) => {
    // The route announcer reads the title, so switching modes is announced.
    expect(await generateMetadata({ searchParams: Promise.resolve(searchParams) })).toEqual({
      title,
    });
  });
});
