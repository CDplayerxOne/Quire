import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FieldError } from "./FieldError";

describe("FieldError", () => {
  it("is an alert with the given id and message", () => {
    render(<FieldError id="e1">That username is taken. Try another.</FieldError>);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("id", "e1");
    expect(alert).toHaveTextContent("That username is taken. Try another.");
  });

  it("leads with a 14px alert icon that screen readers skip", () => {
    render(<FieldError id="e1">Check this field.</FieldError>);

    const icon = screen.getByRole("alert").querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass("lucide-circle-alert", "size-3.5");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("alert").firstElementChild).toBe(icon);
  });

  it("is 13px text in the text colour, with no status colour", () => {
    render(<FieldError id="e1">Check this field.</FieldError>);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("text-[13px]", "text-fg");
    expect(alert.className).not.toMatch(/destructive|deleted|stale/);
  });
});
