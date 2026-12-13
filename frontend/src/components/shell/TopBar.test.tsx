import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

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
});
