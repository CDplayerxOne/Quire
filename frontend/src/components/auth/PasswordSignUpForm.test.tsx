import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";

import { PasswordSignUpForm } from "./PasswordSignUpForm";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signUp: { email: vi.fn() } } }));

const signUpEmail = vi.mocked(authClient.signUp.email);
const replace = vi.fn();
const USERNAME_RULES = "Use 3 to 30 letters, numbers, underscores or dots for your username.";

beforeEach(() => {
  signUpEmail.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ replace } as unknown as ReturnType<typeof useRouter>);
});

async function fillAndSubmit() {
  await userEvent.type(screen.getByLabelText("Username"), "Ada_L");
  await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
  await userEvent.type(screen.getByLabelText("Password"), "correct horse");
  await userEvent.click(screen.getByRole("button", { name: "Create account" }));
}

describe("PasswordSignUpForm", () => {
  it("has labelled fields with hints and the right autocomplete", () => {
    render(<PasswordSignUpForm callbackURL="/" />);

    const username = screen.getByLabelText("Username");
    expect(username).toHaveAttribute("autocomplete", "username");
    expect(username).toHaveAccessibleDescription(
      "3 to 30 letters, numbers, underscores or dots.",
    );
    const email = screen.getByLabelText("Email");
    expect(email).toHaveAttribute("type", "email");
    expect(email).toHaveAttribute("autocomplete", "email");
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(password).toHaveAccessibleDescription("At least 8 characters.");
    for (const field of [username, email, password]) {
      expect(field).toBeRequired();
      expect(field).toHaveClass("h-11");
    }
    expect(screen.getByRole("button", { name: "Create account" })).toHaveClass("h-11");
  });

  it("creates the account, using the username as the name, and goes to the callback", async () => {
    signUpEmail.mockResolvedValue({ data: {}, error: null } as never);
    render(<PasswordSignUpForm callbackURL="/w/1/docs" />);

    await fillAndSubmit();

    expect(signUpEmail).toHaveBeenCalledWith({
      username: "Ada_L",
      name: "Ada_L",
      email: "ada@example.com",
      password: "correct horse",
    });
    expect(replace).toHaveBeenCalledWith("/w/1/docs");
  });

  it("shows that it's creating the account", async () => {
    signUpEmail.mockReturnValue(new Promise(() => {}) as never);
    render(<PasswordSignUpForm callbackURL="/" />);

    await fillAndSubmit();

    expect(screen.getByRole("button", { name: "Creating account…" })).toBeDisabled();
  });

  it.each([
    [
      { status: 400, code: "USERNAME_IS_ALREADY_TAKEN" },
      "Username",
      "That username is taken. Try another.",
    ],
    [{ status: 400, code: "USERNAME_TOO_SHORT" }, "Username", USERNAME_RULES],
    [{ status: 400, code: "INVALID_USERNAME" }, "Username", USERNAME_RULES],
    [
      { status: 400, code: "PASSWORD_TOO_SHORT" },
      "Password",
      "Use at least 8 characters for your password.",
    ],
    [
      { status: 400, code: "PASSWORD_TOO_LONG" },
      "Password",
      "Use at most 128 characters for your password.",
    ],
    [
      { status: 400, code: "INVALID_EMAIL" },
      "Email",
      "Enter an email address, like name@example.com.",
    ],
    [
      { status: 422, code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" },
      "Email",
      "There's already an account with that email. Sign in instead, or use another email.",
    ],
  ])(
    "explains a refused sign-up (%o) once, as the %s field's description",
    async (error, label, message) => {
      signUpEmail.mockResolvedValue({ data: null, error } as never);
      render(<PasswordSignUpForm callbackURL="/" />);

      await fillAndSubmit();

      const field = screen.getByLabelText(label);
      await waitFor(() => expect(field).toHaveFocus());
      expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
      // Focus reads the message as the field's description; a live region as
      // well would read it a second time.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it("reads the message even when the field to fix submitted the form with Enter", async () => {
    // Enter submits from the password field, so focus never leaves it. Focusing it
    // again would do nothing, and with no live region nothing would be read.
    signUpEmail.mockResolvedValue({
      data: null,
      error: { status: 400, code: "PASSWORD_TOO_SHORT" },
    } as never);
    render(<PasswordSignUpForm callbackURL="/" />);
    await userEvent.type(screen.getByLabelText("Username"), "Ada_L");
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
    const password = screen.getByLabelText("Password");
    await userEvent.type(password, "short");
    const focused = vi.fn();
    password.addEventListener("focus", focused);

    await userEvent.keyboard("{Enter}");

    await screen.findByText("Use at least 8 characters for your password.");
    await waitFor(() => expect(focused).toHaveBeenCalled());
    expect(password).toHaveFocus();
    expect(password).toHaveAccessibleDescription(
      expect.stringContaining("Use at least 8 characters for your password."),
    );
  });

  it.each([
    [{ status: 429 }, "Too many tries. Wait a minute, then try again."],
    [{ status: 500 }, "Couldn't create your account. Check your connection and try again."],
  ])("explains a refused sign-up (%o) as an alert", async (error, message) => {
    signUpEmail.mockResolvedValue({ data: null, error } as never);
    render(<PasswordSignUpForm callbackURL="/" />);

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 400, code: "USERNAME_IS_ALREADY_TAKEN" }, "Username"],
    [{ status: 400, code: "INVALID_USERNAME" }, "Username"],
    [{ status: 400, code: "INVALID_EMAIL" }, "Email"],
    [{ status: 422, code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, "Email"],
    [{ status: 400, code: "PASSWORD_TOO_SHORT" }, "Password"],
  ])("marks the field a refusal is about and moves focus to it (%o)", async (error, label) => {
    signUpEmail.mockResolvedValue({ data: null, error } as never);
    render(<PasswordSignUpForm callbackURL="/" />);

    await fillAndSubmit();

    const field = screen.getByLabelText(label);
    await waitFor(() => expect(field).toHaveFocus());
    // The field's description starts with the message about it.
    const messageId = field.getAttribute("aria-describedby")?.split(" ")[0] ?? "";
    const messageEl = document.getElementById(messageId);
    if (!messageEl) throw new Error("The field isn't described by a message");
    const message = messageEl.textContent ?? "";
    expect(messageEl.querySelector("svg.lucide-circle-alert")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    // The message sits under the field it's about.
    expect(field.compareDocumentPosition(messageEl)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      messageEl.compareDocumentPosition(screen.getByRole("button", { name: "Create account" })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(field).toHaveFocus();
    for (const other of ["Username", "Email", "Password"].filter((name) => name !== label)) {
      expect(screen.getByLabelText(other)).not.toHaveAttribute("aria-invalid");
    }
  });

  it("puts focus back on the button when no field was the problem", async () => {
    signUpEmail.mockResolvedValue({ data: null, error: { status: 429 } } as never);
    render(<PasswordSignUpForm callbackURL="/" />);

    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("svg")).toBeNull();
    expect(screen.getByRole("button", { name: "Create account" })).toHaveFocus();
  });

  it("explains a network failure", async () => {
    signUpEmail.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PasswordSignUpForm callbackURL="/" />);

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't create your account. Check your connection and try again.",
    );
  });
});
