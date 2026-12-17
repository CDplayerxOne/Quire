import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FieldError } from "./FieldError";
import { TextField } from "./TextField";

// The error look comes from these classes; e2e/sign-in.spec.ts checks the
// computed colours in both themes.
const ERROR_CLASSES = [
  "aria-[invalid=true]:border-fg",
  "aria-[invalid=true]:ring-1",
  "aria-[invalid=true]:ring-inset",
  "aria-[invalid=true]:ring-fg",
];

describe("TextField", () => {
  it("is a labelled 44px input with radius 8, a strong border and surface 1", () => {
    render(<TextField label="Email" name="email" />);

    const field = screen.getByLabelText("Email");
    expect(field).toHaveClass("h-11", "rounded-lg", "border", "border-line-strong", "bg-surface-1");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(field).not.toHaveAccessibleDescription();
  });

  it("reads its hint with it", () => {
    render(<TextField label="Password" hint="At least 8 characters." />);

    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(
      "At least 8 characters.",
    );
  });

  it("carries the error style, keyed to aria-invalid", () => {
    render(<TextField label="Email" />);

    expect(screen.getByLabelText("Email")).toHaveClass(...ERROR_CLASSES);
  });

  it("is invalid and reads the error before its hint when given an error id", () => {
    render(
      <>
        <TextField label="Password" hint="At least 8 characters." errorId="pw-error" />
        <p id="pw-error">Use at least 8 characters for your password.</p>
      </>,
    );

    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "Use at least 8 characters for your password. At least 8 characters.",
    );
  });

  it("shows an error message straight under the input, above the hint", () => {
    render(
      <TextField
        label="Username"
        hint="3 to 30 letters, numbers, underscores or dots."
        errorId="name-error"
        error={<FieldError id="name-error">That username is taken. Try another.</FieldError>}
      />,
    );

    const field = screen.getByLabelText("Username");
    const message = screen.getByText("That username is taken. Try another.");
    const hint = screen.getByText("3 to 30 letters, numbers, underscores or dots.");
    expect(field.compareDocumentPosition(message)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(message.compareDocumentPosition(hint)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(field).toHaveAccessibleDescription(
      "That username is taken. Try another. 3 to 30 letters, numbers, underscores or dots.",
    );
  });
});
