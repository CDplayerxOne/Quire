import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AppShell } from "./AppShell";
import { Rail } from "./Rail";
import { TopBar } from "./TopBar";

function renderShell() {
  render(
    <AppShell
      rail={<Rail active="docs" docsHref="/w/1/docs" stacksHref="/w/1/stacks" />}
      topBar={
        <TopBar
          workspace={{ id: "1", name: "Preview workspace" }}
          workspaces={[{ id: "1", name: "Preview workspace", href: "/w/1" }]}
        />
      }
    >
      <h1>Page content</h1>
    </AppShell>,
  );
}

describe("AppShell", () => {
  it("lays out the rail, top bar and main landmarks", () => {
    renderShell();
    expect(screen.getByRole("navigation", { name: "Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("puts its children in main", () => {
    renderShell();
    expect(
      within(screen.getByRole("main")).getByRole("heading", { name: "Page content" }),
    ).toBeInTheDocument();
  });

  it("starts with a skip link that targets main", () => {
    renderShell();
    const skip = screen.getAllByRole("link")[0];
    expect(skip).toHaveAccessibleName("Skip to content");
    const main = screen.getByRole("main");
    expect(skip).toHaveAttribute("href", `#${main.id}`);
    // Focusable from script, so following the link moves focus into main.
    expect(main).toHaveAttribute("tabindex", "-1");
  });
});
