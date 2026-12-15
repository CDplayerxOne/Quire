import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";

import { SignInWithGoogle } from "./SignInWithGoogle";

vi.mock("@/lib/auth-client", () => ({
  authClient: { signIn: { social: vi.fn() } },
}));

const social = vi.mocked(authClient.signIn.social);
const ERROR = "Couldn't sign in with Google. Try again.";

// The page checks callbackURL with safeCallbackURL and builds errorCallbackURL.
const defaults = { callbackURL: "/", errorCallbackURL: "/sign-in" };

beforeEach(() => {
  social.mockReset();
});

describe("SignInWithGoogle", () => {
  it("offers Google as a large primary button", () => {
    render(<SignInWithGoogle {...defaults} />);
    const button = screen.getByRole("button", { name: "Continue with Google" });
    expect(button).toBeEnabled();
    expect(button).toHaveClass("h-11", "bg-fg", "text-ground");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("starts Google sign-in and shows that it's redirecting", async () => {
    social.mockReturnValue(new Promise(() => {}) as never);
    render(
      <SignInWithGoogle
        callbackURL="/w/1/docs"
        errorCallbackURL="/sign-in?mode=sign-up&callbackURL=%2Fw%2F1%2Fdocs"
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/w/1/docs",
      errorCallbackURL: "/sign-in?mode=sign-up&callbackURL=%2Fw%2F1%2Fdocs",
    });
    const pending = screen.getByRole("button", { name: "Redirecting to Google…" });
    expect(pending).toBeDisabled();
  });

  it("explains a failed request and lets you try again", async () => {
    social.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } } as never);
    render(<SignInWithGoogle {...defaults} />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(ERROR);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
  });

  it("explains a network failure", async () => {
    social.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<SignInWithGoogle {...defaults} />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(ERROR);
  });

  it("explains an error Google sent back", () => {
    render(<SignInWithGoogle {...defaults} callbackError="access_denied" />);
    expect(screen.getByRole("alert")).toHaveTextContent(ERROR);
    expect(screen.getByRole("alert")).not.toHaveTextContent("access_denied");
  });

  it("explains that the email already has a password account", () => {
    // Better Auth won't join a Google sign-in to an account whose email isn't verified.
    render(<SignInWithGoogle {...defaults} callbackError="account_not_linked" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "There's already a Quire account with that email. Sign in with your username or email and password instead.",
    );
  });

  it("replaces that explanation when a new try fails for another reason", async () => {
    social.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } } as never);
    render(<SignInWithGoogle {...defaults} callbackError="account_not_linked" />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(ERROR);
  });
});
