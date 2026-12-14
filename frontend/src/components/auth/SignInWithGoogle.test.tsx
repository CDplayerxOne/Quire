import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSearchParams } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";

import { SignInWithGoogle } from "./SignInWithGoogle";

vi.mock("next/navigation", () => ({ useSearchParams: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  authClient: { signIn: { social: vi.fn() } },
}));

const social = vi.mocked(authClient.signIn.social);
const ERROR = "Couldn't sign in with Google. Try again.";

function withSearch(search: string) {
  vi.mocked(useSearchParams).mockReturnValue(
    new URLSearchParams(search) as ReturnType<typeof useSearchParams>,
  );
}

beforeEach(() => {
  social.mockReset();
  withSearch("");
});

describe("SignInWithGoogle", () => {
  it("offers Google as a large primary button", () => {
    render(<SignInWithGoogle />);
    const button = screen.getByRole("button", { name: "Continue with Google" });
    expect(button).toBeEnabled();
    expect(button).toHaveClass("h-11", "bg-fg", "text-ground");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("starts Google sign-in and shows that it's redirecting", async () => {
    withSearch("callbackURL=%2Fw%2F1%2Fdocs");
    social.mockReturnValue(new Promise(() => {}) as never);
    render(<SignInWithGoogle />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/w/1/docs",
      errorCallbackURL: "/sign-in?callbackURL=%2Fw%2F1%2Fdocs",
    });
    const pending = screen.getByRole("button", { name: "Redirecting to Google…" });
    expect(pending).toBeDisabled();
  });

  it("never sends a callback outside the site", async () => {
    withSearch("callbackURL=https%3A%2F%2Fevil.example");
    social.mockReturnValue(new Promise(() => {}) as never);
    render(<SignInWithGoogle />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({ callbackURL: "/", errorCallbackURL: "/sign-in?callbackURL=%2F" }),
    );
  });

  it("explains a failed request and lets you try again", async () => {
    social.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } } as never);
    render(<SignInWithGoogle />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(ERROR);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
  });

  it("explains a network failure", async () => {
    social.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<SignInWithGoogle />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(ERROR);
  });

  it("explains an error Google sent back", () => {
    withSearch("error=access_denied");
    render(<SignInWithGoogle />);
    expect(screen.getByRole("alert")).toHaveTextContent(ERROR);
    expect(screen.getByRole("alert")).not.toHaveTextContent("access_denied");
  });
});
