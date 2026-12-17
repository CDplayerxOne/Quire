import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FieldError } from "./FieldError";

describe("FieldError", () => {
  it("is a message with the given id", () => {
    render(<FieldError id="e1">That username is taken. Try another.</FieldError>);

    const message = screen.getByText("That username is taken. Try another.").closest("p");
    expect(message).toHaveAttribute("id", "e1");
  });

  it("is not a live region", () => {
    // Forms move focus to the field to fix, which reads this message as its
    // description. A live region as well would read it twice.
    render(<FieldError id="e1">That username is taken. Try another.</FieldError>);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const message = screen.getByText("That username is taken. Try another.").closest("p");
    expect(message).not.toHaveAttribute("role");
    expect(message).not.toHaveAttribute("aria-live");
  });

  it("leads with a 14px alert icon that screen readers skip", () => {
    render(<FieldError id="e1">Check this field.</FieldError>);

    const message = screen.getByText("Check this field.").closest("p");
    const icon = message?.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass("lucide-circle-alert", "size-3.5");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(message?.firstElementChild).toBe(icon);
  });

  it("is 13px text in the text colour, with no status colour", () => {
    render(<FieldError id="e1">Check this field.</FieldError>);

    const message = screen.getByText("Check this field.").closest("p");
    expect(message).toHaveClass("text-[13px]", "text-fg");
    expect(message?.className).not.toMatch(/destructive|deleted|stale/);
  });
});
