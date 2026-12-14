import { render, screen } from "@testing-library/react";
import { useSearchParams } from "next/navigation";
import { describe, expect, it, vi } from "vitest";

import { SignInScreen } from "./SignInScreen";

vi.mock("next/navigation", () => ({ useSearchParams: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signIn: { social: vi.fn() } } }));

describe("SignInScreen", () => {
  it("shows the Quire lockup, a heading and the Google button", () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams() as ReturnType<typeof useSearchParams>,
    );
    render(<SignInScreen />);

    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Quire" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to Quire" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });
});
