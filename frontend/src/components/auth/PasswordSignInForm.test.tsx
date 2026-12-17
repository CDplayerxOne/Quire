import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";

import { PasswordSignInForm } from "./PasswordSignInForm";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  authClient: { signIn: { email: vi.fn(), username: vi.fn() } },
}));

const signInEmail = vi.mocked(authClient.signIn.email);
const signInUsername = vi.mocked(authClient.signIn.username);
const replace = vi.fn();

const WRONG_USERNAME = "That username or password isn't right. Check them and try again.";
const WRONG_EMAIL = "That email or password isn't right. Check them and try again.";

beforeEach(() => {
  signInEmail.mockReset();
  signInUsername.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ replace } as unknown as ReturnType<typeof useRouter>);
});

async function fillAndSubmit(identifier: string, password = "correct horse") {
  await userEvent.type(screen.getByLabelText("Username or email"), identifier);
  await userEvent.type(screen.getByLabelText("Password"), password);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("PasswordSignInForm", () => {
  it("has labelled fields that password managers recognise, and a large button", () => {
    render(<PasswordSignInForm callbackURL="/" />);

    const identifier = screen.getByLabelText("Username or email");
    expect(identifier).toHaveAttribute("autocomplete", "username");
    expect(identifier).toBeRequired();
    expect(identifier).toHaveClass("h-11");
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    expect(password).toBeRequired();
    expect(screen.getByRole("button", { name: "Sign in" })).toHaveClass("h-11");
    expect(screen.queryByText(/forgot/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("signs in by username and goes to the callback", async () => {
    signInUsername.mockResolvedValue({ data: {}, error: null } as never);
    render(<PasswordSignInForm callbackURL="/w/1/docs" />);

    await fillAndSubmit(" Ada_L ");

    expect(signInUsername).toHaveBeenCalledWith({ username: "Ada_L", password: "correct horse" });
    expect(signInEmail).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith("/w/1/docs");
  });

  it("signs in by email when the identifier has an @", async () => {
    signInEmail.mockResolvedValue({ data: {}, error: null } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada@example.com");

    expect(signInEmail).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: "correct horse",
    });
    expect(signInUsername).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("shows that it's signing in and blocks a second submit", async () => {
    signInUsername.mockReturnValue(new Promise(() => {}) as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
  });

  it.each([
    ["ada_l", { status: 401, code: "INVALID_USERNAME_OR_PASSWORD" }, WRONG_USERNAME],
    ["ab", { status: 422, code: "USERNAME_TOO_SHORT" }, WRONG_USERNAME],
    ["ada@example.com", { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }, WRONG_EMAIL],
    ["ada@", { status: 400, code: "INVALID_EMAIL" }, WRONG_EMAIL],
  ])(
    "explains wrong details for %s (%o) as the password's description",
    async (identifier, error, message) => {
      signInUsername.mockResolvedValue({ data: null, error } as never);
      signInEmail.mockResolvedValue({ data: null, error } as never);
      render(<PasswordSignInForm callbackURL="/" />);

      await fillAndSubmit(identifier);

      const password = screen.getByLabelText("Password");
      await waitFor(() => expect(password).toHaveFocus());
      expect(password).toHaveAccessibleDescription(message);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ status: 429 }, "Too many tries. Wait a minute, then try again."],
    [{ status: 500 }, "Couldn't sign in. Check your connection and try again."],
  ])("explains a refused sign-in (%o) as an alert", async (error, message) => {
    signInUsername.mockResolvedValue({ data: null, error } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("announces wrong details once, as the password's description", async () => {
    signInUsername.mockResolvedValue({
      data: null,
      error: { status: 401, code: "INVALID_USERNAME_OR_PASSWORD" },
    } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    const message = await screen.findByText(WRONG_USERNAME);
    // Focus on the password reads the message as its description; a live
    // region as well would read it a second time.
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(message.closest("[role=alert], [aria-live]")).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reads the message even when the password was submitted with Enter", async () => {
    // Enter submits from the password field, so focus never leaves it. Focusing it
    // again would do nothing, and with no live region nothing would be read.
    signInUsername.mockResolvedValue({
      data: null,
      error: { status: 401, code: "INVALID_USERNAME_OR_PASSWORD" },
    } as never);
    render(<PasswordSignInForm callbackURL="/" />);
    await userEvent.type(screen.getByLabelText("Username or email"), "ada_l");
    const password = screen.getByLabelText("Password");
    await userEvent.type(password, "wrong password");
    const focused = vi.fn();
    password.addEventListener("focus", focused);

    await userEvent.keyboard("{Enter}");

    await screen.findByText(WRONG_USERNAME);
    await waitFor(() => expect(focused).toHaveBeenCalled());
    expect(password).toHaveFocus();
    expect(password).toHaveAccessibleDescription(WRONG_USERNAME);
  });

  it("marks both fields invalid, reads the message with them, focuses the password", async () => {
    signInUsername.mockResolvedValue({
      data: null,
      error: { status: 401, code: "INVALID_USERNAME_OR_PASSWORD" },
    } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    await screen.findByText(WRONG_USERNAME);
    for (const label of ["Username or email", "Password"]) {
      const field = screen.getByLabelText(label);
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAccessibleDescription(WRONG_USERNAME);
    }
    expect(screen.getByLabelText("Password")).toHaveFocus();
  });

  it("shows the wrong-details message under the password, led by the alert icon", async () => {
    signInUsername.mockResolvedValue({
      data: null,
      error: { status: 401, code: "INVALID_USERNAME_OR_PASSWORD" },
    } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    const message = (await screen.findByText(WRONG_USERNAME)).closest("p");
    if (!message) throw new Error("The message isn't in a paragraph");
    expect(message.querySelector("svg.lucide-circle-alert")).toHaveAttribute("aria-hidden", "true");
    const password = screen.getByLabelText("Password");
    const button = screen.getByRole("button", { name: "Sign in" });
    expect(password.compareDocumentPosition(message)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(message.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each([
    ["too many tries", { status: 429 }],
    ["a server error", { status: 500 }],
  ])("doesn't mark the fields or show the field icon for %s", async (_name, error) => {
    signInUsername.mockResolvedValue({ data: null, error } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("svg")).toBeNull();
    // Not a field error, so it stays under the button.
    expect(screen.getByRole("button", { name: "Sign in" }).compareDocumentPosition(alert)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    for (const label of ["Username or email", "Password"]) {
      expect(screen.getByLabelText(label)).not.toHaveAttribute("aria-invalid");
    }
  });

  it("puts focus back on the button when the fields weren't the problem", async () => {
    signInUsername.mockResolvedValue({ data: null, error: { status: 500 } } as never);
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    await screen.findByRole("alert");
    expect(screen.getByLabelText("Username or email")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Password")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("button", { name: "Sign in" })).toHaveFocus();
  });

  it("explains a network failure", async () => {
    signInUsername.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PasswordSignInForm callbackURL="/" />);

    await fillAndSubmit("ada_l");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't sign in. Check your connection and try again.");
    expect(alert.querySelector("svg")).toBeNull();
    expect(screen.getByLabelText("Password")).not.toHaveAttribute("aria-invalid");
  });
});
