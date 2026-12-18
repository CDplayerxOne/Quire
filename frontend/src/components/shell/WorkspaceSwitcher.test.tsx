import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createLinkRouter } from "@/test/link-router";

import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const workspaces = [
  { id: "1", name: "Preview workspace", href: "/w/1" },
  { id: "2", name: "Second workspace", href: "/w/2" },
];

function renderSwitcher() {
  render(
    <>
      <WorkspaceSwitcher current={{ id: "1", name: "Preview workspace" }} workspaces={workspaces} />
      <p>Outside</p>
      <button type="button">After</button>
    </>,
  );
  return screen.getByRole("button", { name: "Preview workspace" });
}

describe("WorkspaceSwitcher", () => {
  it("starts collapsed, showing the current workspace's name", () => {
    const button = renderSwitcher();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("opens to list every workspace as a link", async () => {
    const button = renderSwitcher();
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("list");
    expect(button).toHaveAttribute("aria-controls", list.id);
    expect(screen.getByRole("link", { name: "Preview workspace" })).toHaveAttribute(
      "href",
      "/w/1",
    );
    expect(screen.getByRole("link", { name: "Second workspace" })).toHaveAttribute(
      "href",
      "/w/2",
    );
  });

  // "true", not "page": the workspace link isn't the page you're on (that's
  // usually a doc in it), and the rail already marks the current page.
  it("marks the current workspace", async () => {
    await userEvent.click(renderSwitcher());
    expect(screen.getByRole("link", { name: "Preview workspace" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByRole("link", { name: "Second workspace" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("closes on Escape and returns focus to the button", async () => {
    const user = userEvent.setup();
    const button = renderSwitcher();
    await user.click(button);
    await user.tab();
    expect(screen.getByRole("link", { name: "Preview workspace" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  // Safari and Firefox on macOS don't focus a button when it's clicked, so Escape
  // must work while focus is still on the page body.
  it("closes on Escape when focus isn't inside it", async () => {
    const user = userEvent.setup();
    const button = renderSwitcher();
    await user.click(button);
    act(() => button.blur());
    expect(document.body).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });

  it("opens and closes from the keyboard", async () => {
    const user = userEvent.setup();
    const button = renderSwitcher();
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("closes when you click outside it", async () => {
    const user = userEvent.setup();
    const button = renderSwitcher();
    await user.click(button);
    await user.click(screen.getByText("Outside"));
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("closes when focus moves out of it", async () => {
    const user = userEvent.setup();
    const button = renderSwitcher();
    await user.click(button);
    await user.tab(); // first workspace
    await user.tab(); // second workspace
    await user.tab(); // out of the switcher
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  describe("leaving", () => {
    function renderGuarded(canLeave: () => boolean) {
      const router = createLinkRouter();
      render(
        <WorkspaceSwitcher
          current={{ id: "1", name: "Preview workspace" }}
          workspaces={workspaces}
          canLeave={canLeave}
        />,
        { wrapper: router.wrapper },
      );
      return router;
    }

    it("asks before switching workspace and stays when refused", async () => {
      const canLeave = vi.fn(() => false);
      const router = renderGuarded(canLeave);
      await userEvent.click(screen.getByRole("button", { name: "Preview workspace" }));
      await userEvent.click(screen.getByRole("link", { name: "Second workspace" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("keeps the selected link focused if keyboard navigation is cancelled", async () => {
      const user = userEvent.setup();
      const router = renderGuarded(() => false);
      const trigger = screen.getByRole("button", { name: "Preview workspace" });
      trigger.focus();
      await user.keyboard("{Enter}");
      await user.tab();
      await user.tab();
      const link = screen.getByRole("link", { name: "Second workspace" });
      expect(link).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(link).toHaveFocus();
      expect(router.push).not.toHaveBeenCalled();
    });

    it("switches when leaving is fine", async () => {
      const router = renderGuarded(() => true);
      await userEvent.click(screen.getByRole("button", { name: "Preview workspace" }));
      await userEvent.click(screen.getByRole("link", { name: "Second workspace" }));
      expect(router.push.mock.calls[0][0]).toBe("/w/2");
    });

    it("doesn't ask for a Ctrl or Cmd click", async () => {
      const canLeave = vi.fn(() => false);
      renderGuarded(canLeave);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Preview workspace" }));
      const second = screen.getByRole("link", { name: "Second workspace" });
      // jsdom can't open a tab; stop the default so it doesn't try.
      second.addEventListener("click", (event) => event.preventDefault());
      await user.keyboard("{Control>}");
      await user.click(second);
      await user.keyboard("{/Control}");
      expect(canLeave).not.toHaveBeenCalled();
    });
  });
});
