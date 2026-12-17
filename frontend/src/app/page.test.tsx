import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";
import { getSession, type Session } from "@/lib/session";

import Home from "./page";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));

const signOut = vi.mocked(authClient.signOut);
const refresh = vi.fn();

function signedInAs(name: string) {
  vi.mocked(getSession).mockResolvedValue({
    session: { id: "s1" },
    user: { id: "u1", name, email: "ada@example.com" },
  } as Session);
}

beforeEach(() => {
  signOut.mockReset();
  refresh.mockReset();
  vi.mocked(useRouter).mockReturnValue({ refresh } as unknown as ReturnType<typeof useRouter>);
});

describe("Home", () => {
  it("offers sign-in when signed out", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    render(await Home());

    expect(screen.getByRole("img", { name: "Quire" })).toBeInTheDocument();
    expect(screen.getByText("Quire is being rebuilt.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open docs" })).not.toBeInTheDocument();
  });

  it("links a signed-in person to their docs", async () => {
    signedInAs("Ada Lovelace");
    render(await Home());
    expect(screen.getByRole("link", { name: "Open docs" })).toHaveAttribute("href", "/docs");
  });

  it("shows who is signed in and a way to sign out", async () => {
    signedInAs("Ada Lovelace");
    render(await Home());

    expect(screen.getByText("Quire is being rebuilt.")).toBeInTheDocument();
    expect(screen.getByText(/Ada Lovelace/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });

  it("links to settings when signed in, and not when signed out", async () => {
    signedInAs("Ada Lovelace");
    const { unmount } = render(await Home());
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
    unmount();

    vi.mocked(getSession).mockResolvedValue(null);
    render(await Home());
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("signs out and refreshes the page", async () => {
    signedInAs("Ada Lovelace");
    signOut.mockResolvedValue({ data: { success: true }, error: null } as never);
    render(await Home());

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(signOut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it("explains a failed sign-out", async () => {
    signedInAs("Ada Lovelace");
    signOut.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } } as never);
    render(await Home());

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't sign out. Try again.");
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });
});
