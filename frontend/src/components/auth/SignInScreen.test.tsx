import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";

import { SignInScreen } from "./SignInScreen";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signIn: { social: vi.fn(), email: vi.fn(), username: vi.fn() },
    signUp: { email: vi.fn() },
  },
}));

beforeEach(() => {
  vi.mocked(useRouter).mockReturnValue({ replace: vi.fn() } as unknown as ReturnType<
    typeof useRouter
  >);
});

describe("SignInScreen", () => {
  it("shows the Quire lockup, a heading and Google first, then the password form", () => {
    render(<SignInScreen mode="sign-in" callbackURL="/" />);

    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Quire" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to Quire" })).toBeInTheDocument();
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons).toEqual(["Continue with Google", "Sign in"]);
    expect(screen.getByText("or")).toBeInTheDocument();
    expect(screen.getByLabelText("Username or email")).toBeInTheDocument();
  });

  it("links to account creation, keeping where to go after", () => {
    render(<SignInScreen mode="sign-in" callbackURL="/w/1/docs" />);

    const prompt = screen.getByText(/New to Quire\?/);
    expect(within(prompt).getByRole("link", { name: "Create an account" })).toHaveAttribute(
      "href",
      "/sign-in?mode=sign-up&callbackURL=%2Fw%2F1%2Fdocs",
    );
  });

  it("shows the sign-up form, with a way back to sign-in", () => {
    render(<SignInScreen mode="sign-up" callbackURL="/" />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Create your Quire account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
    const prompt = screen.getByText(/Already have an account\?/);
    expect(within(prompt).getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
  });

  it.each([
    ["sign-in", "/sign-in?callbackURL=%2Fw%2F1"],
    ["sign-up", "/sign-in?mode=sign-up&callbackURL=%2Fw%2F1"],
  ] as const)("sends a failed Google sign-in back to %s", async (mode, errorCallbackURL) => {
    const social = vi.mocked(authClient.signIn.social);
    social.mockReturnValue(new Promise(() => {}) as never);
    render(<SignInScreen mode={mode} callbackURL="/w/1" />);

    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/w/1",
      errorCallbackURL,
    });
  });

  it("explains an error Google sent back", () => {
    render(<SignInScreen mode="sign-in" callbackURL="/" callbackError="access_denied" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't sign in with Google. Try again.");
  });
});
