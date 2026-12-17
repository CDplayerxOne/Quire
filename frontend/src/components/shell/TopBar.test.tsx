import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createLinkRouter } from "@/test/link-router";

import { TopBar } from "./TopBar";

const workspace = { id: "1", name: "Preview workspace" };
const workspaces = [
  { id: "1", name: "Preview workspace", href: "/w/1" },
  { id: "2", name: "Second workspace", href: "/w/2" },
];

describe("TopBar", () => {
  it("is a banner holding the workspace switcher", () => {
    render(<TopBar workspace={workspace} workspaces={workspaces} />);
    const header = screen.getByRole("banner");
    expect(
      within(header).getByRole("button", { name: "Preview workspace" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("links New doc when it has somewhere to go", () => {
    render(<TopBar workspace={workspace} workspaces={workspaces} newDocHref="/w/1/new" />);
    expect(screen.getByRole("link", { name: "New doc" })).toHaveAttribute("href", "/w/1/new");
  });

  it("disables New doc when there's nowhere to create one", () => {
    render(<TopBar workspace={workspace} workspaces={workspaces} />);
    expect(screen.queryByRole("link", { name: "New doc" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New doc" })).toBeDisabled();
  });

  it("runs onNewDoc when New doc has no href", async () => {
    const onNewDoc = vi.fn();
    render(<TopBar workspace={workspace} workspaces={workspaces} onNewDoc={onNewDoc} />);
    expect(screen.queryByRole("link", { name: "New doc" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(onNewDoc).toHaveBeenCalledTimes(1);
  });

  it("prefers newDocHref when both are given", () => {
    render(
      <TopBar
        workspace={workspace}
        workspaces={workspaces}
        newDocHref="/w/1/new"
        onNewDoc={vi.fn()}
      />,
    );
    expect(screen.getByRole("link", { name: "New doc" })).toHaveAttribute("href", "/w/1/new");
  });

  it("shows New doc as pending and stops a second press", async () => {
    const onNewDoc = vi.fn();
    render(
      <TopBar workspace={workspace} workspaces={workspaces} onNewDoc={onNewDoc} newDocPending />,
    );
    const button = screen.getByRole("button", { name: "Creating doc…" });
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onNewDoc).not.toHaveBeenCalled();
  });

  it("shows the current location", () => {
    render(<TopBar workspace={workspace} workspaces={workspaces} location="Shell preview" />);
    expect(within(screen.getByRole("banner")).getByText("Shell preview")).toBeInTheDocument();
  });

  it("renders the actions for the current context", () => {
    render(
      <TopBar
        workspace={workspace}
        workspaces={workspaces}
        actions={<button type="button">Publish</button>}
      />,
    );
    expect(
      within(screen.getByRole("banner")).getByRole("button", { name: "Publish" }),
    ).toBeInTheDocument();
  });

  describe("leaving", () => {
    it("New doc asks first and does nothing when refused", async () => {
      const onNewDoc = vi.fn();
      const canLeave = vi.fn(() => false);
      render(
        <TopBar
          workspace={workspace}
          workspaces={workspaces}
          onNewDoc={onNewDoc}
          canLeave={canLeave}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: "New doc" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(onNewDoc).not.toHaveBeenCalled();
    });

    it("New doc runs onNewDoc when allowed", async () => {
      const onNewDoc = vi.fn();
      render(
        <TopBar
          workspace={workspace}
          workspaces={workspaces}
          onNewDoc={onNewDoc}
          canLeave={() => true}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: "New doc" }));
      expect(onNewDoc).toHaveBeenCalledTimes(1);
    });

    it("New doc link asks first", async () => {
      const router = createLinkRouter();
      const canLeave = vi.fn(() => false);
      render(
        <TopBar
          workspace={workspace}
          workspaces={workspaces}
          newDocHref="/w/1/new"
          canLeave={canLeave}
        />,
        { wrapper: router.wrapper },
      );
      await userEvent.click(screen.getByRole("link", { name: "New doc" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("passes canLeave to the workspace switcher", async () => {
      const router = createLinkRouter();
      const canLeave = vi.fn(() => false);
      render(<TopBar workspace={workspace} workspaces={workspaces} canLeave={canLeave} />, {
        wrapper: router.wrapper,
      });
      await userEvent.click(screen.getByRole("button", { name: "Preview workspace" }));
      await userEvent.click(screen.getByRole("link", { name: "Second workspace" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(router.push).not.toHaveBeenCalled();
    });
  });
});
