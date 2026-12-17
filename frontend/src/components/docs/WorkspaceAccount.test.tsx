import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";
import { createLinkRouter } from "@/test/link-router";

import { WorkspaceFrame } from "./WorkspaceFrame";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function setup(unsavedChanges = false) {
  const { push, wrapper } = createLinkRouter();
  render(
    <WorkspaceFrame workspaces={[]} current={null} accountName="Sam Lee" unsavedChanges={unsavedChanges}>
      <button>Outside</button>
    </WorkspaceFrame>,
    { wrapper },
  );
  return { trigger: screen.getByRole("button", { name: "Account" }), user: userEvent.setup(), push };
}

it("opens from the rail, tabs to Settings, and returns focus on Escape", async () => {
  const { trigger, user } = setup();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  await user.tab();
  const settings = screen.getByRole("link", { name: "Settings" });
  expect(settings).toHaveFocus();
  expect(settings).toHaveAttribute("href", "/settings");
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Outside" }));
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("asks before leaving unsaved work via Settings or sign-out", async () => {
  const { trigger, user, push } = setup(true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.click(trigger);
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(push).not.toHaveBeenCalled();
  expect(authClient.signOut).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(screen.getByRole("link", { name: "Settings" }));
  expect(push).toHaveBeenCalledOnce();
});

it("lets a person retry a failed sign-out, then refreshes the session", async () => {
  const { trigger, user } = setup();
  vi.mocked(authClient.signOut)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ error: null } as never);
  await user.click(trigger);
  const signOut = screen.getByRole("button", { name: "Sign out" });
  await user.click(signOut);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't sign out");
  await user.click(signOut);
  expect(refresh).toHaveBeenCalledOnce();
});
