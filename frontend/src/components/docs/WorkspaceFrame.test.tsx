import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LEAVE_MESSAGE } from "@/components/shell/leave-guard";
import { createLinkRouter } from "@/test/link-router";

import { WorkspaceFrame } from "./WorkspaceFrame";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const workspaces = [
  { id: "w1", name: "Course notes" },
  { id: "w 2", name: "Side project" },
];

describe("WorkspaceFrame", () => {
  it("puts the page in the app shell with Docs active for the current workspace", () => {
    render(
      <WorkspaceFrame workspaces={workspaces} current={workspaces[1]} accountName="Sam Lee">
        <h1>Page</h1>
      </WorkspaceFrame>,
    );
    const rail = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(rail).getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "/docs?workspace=w%202",
    );
    expect(within(rail).getByRole("link", { name: "Docs" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(rail).getByRole("link", { name: "Stacks" })).toHaveAttribute("href", "/stacks?workspace=w%202");
    expect(within(rail).getByRole("button", { name: "Account" })).toHaveTextContent("SL");
    expect(within(screen.getByRole("main")).getByRole("heading", { name: "Page" })).toBeVisible();
  });

  it("switches workspaces through the docs list", async () => {
    render(
      <WorkspaceFrame workspaces={workspaces} current={workspaces[0]} accountName="Sam">
        <p>Page</p>
      </WorkspaceFrame>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Course notes" }));
    expect(screen.getByRole("link", { name: "Side project" })).toHaveAttribute(
      "href",
      "/docs?workspace=w%202",
    );
  });

  it("passes New doc, the location and the actions to the top bar", async () => {
    const onNewDoc = vi.fn();
    render(
      <WorkspaceFrame
        workspaces={workspaces}
        current={workspaces[0]}
        accountName="Sam"
        location="My doc"
        actions={<button type="button">Edit</button>}
        onNewDoc={onNewDoc}
      >
        <p>Page</p>
      </WorkspaceFrame>,
    );
    const banner = screen.getByRole("banner");
    expect(within(banner).getByText("My doc")).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    await userEvent.click(within(banner).getByRole("button", { name: "New doc" }));
    expect(onNewDoc).toHaveBeenCalledTimes(1);
  });

  it("keeps the rail and an empty top bar when there's no workspace yet", () => {
    render(
      <WorkspaceFrame workspaces={[]} current={null} accountName="Sam">
        <h1>Create a workspace</h1>
      </WorkspaceFrame>,
    );
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New doc" })).not.toBeInTheDocument();
  });

  it("keeps the location and actions in the top bar when the workspace isn't known", () => {
    render(
      <WorkspaceFrame
        workspaces={[]}
        current={null}
        accountName="Sam"
        location="My doc"
        actions={<button type="button">Save</button>}
      >
        <p>Page</p>
      </WorkspaceFrame>,
    );
    const banner = screen.getByRole("banner");
    expect(within(banner).getByText("My doc")).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("asks only when there are unsaved changes", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onNewDoc = vi.fn();
    const router = createLinkRouter();
    const { rerender } = render(
      <WorkspaceFrame workspaces={workspaces} current={workspaces[0]} onNewDoc={onNewDoc}>
        <p>Page</p>
      </WorkspaceFrame>,
      { wrapper: router.wrapper },
    );
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(onNewDoc).toHaveBeenCalledTimes(1);

    rerender(
      <WorkspaceFrame
        workspaces={workspaces}
        current={workspaces[0]}
        onNewDoc={onNewDoc}
        unsavedChanges
      >
        <p>Page</p>
      </WorkspaceFrame>,
    );
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    await userEvent.click(screen.getByRole("link", { name: "Stacks" }));
    await userEvent.click(screen.getByRole("button", { name: "Course notes" }));
    await userEvent.click(screen.getByRole("link", { name: "Side project" }));
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);
    expect(onNewDoc).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });
});
