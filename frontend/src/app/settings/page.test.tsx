import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuth } from "@/lib/auth";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import SettingsPage, { metadata } from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

function requestWithCookie(cookie?: string) {
  vi.mocked(headers).mockResolvedValue(
    new Headers(cookie ? { cookie } : {}) as Awaited<ReturnType<typeof headers>>,
  );
}

beforeEach(() => {
  vi.mocked(redirect).mockClear();
  vi.mocked(getAuth).mockReset();
});

describe("Settings page", () => {
  it("redirects signed-out visitors to sign-in with callbackURL /settings", async () => {
    requestWithCookie();

    await expect(SettingsPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/sign-in?callbackURL=%2Fsettings");
  });

  it("shows the Claude API key settings to a signed-in person", async () => {
    requestWithCookie("better-auth.session_token=abc");
    vi.mocked(getAuth).mockReturnValue({
      api: {
        getSession: vi.fn().mockResolvedValue({
          session: { id: "s1" },
          user: { id: "u1", name: "Ada" },
        }),
      },
    } as never);
    server.use(
      http.get("*/api/backend/me/api-keys/anthropic", () =>
        HttpResponse.json({ provider: "anthropic", saved: false, last_four: null, updated_at: null }),
      ),
    );

    renderWithQuery(await SettingsPage());

    expect(metadata.title).toBe("Settings · Quire");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("heading", { level: 2, name: "Claude API key" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Claude API key")).toBeInTheDocument();
  });
});
