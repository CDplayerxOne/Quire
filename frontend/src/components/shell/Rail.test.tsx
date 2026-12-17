import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createLinkRouter } from "@/test/link-router";

import { AccountButton } from "./AccountButton";
import { Rail } from "./Rail";

function renderRail(active: "docs" | "stacks" | null = "docs") {
  render(
    <Rail
      active={active}
      docsHref="/w/1/docs"
      stacksHref="/w/1/stacks"
      account={<AccountButton name="Sam Lee" />}
    />,
  );
  return screen.getByRole("navigation", { name: "Workspace" });
}

describe("Rail", () => {
  it("is a navigation landmark named Workspace", () => {
    expect(renderRail()).toBeInTheDocument();
  });

  it("shows the Quire logo", () => {
    const rail = renderRail();
    expect(within(rail).getByRole("img", { name: "Quire" })).toBeInTheDocument();
  });

  it("links Docs and Stacks to the given places", () => {
    const rail = renderRail();
    expect(within(rail).getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "/w/1/docs",
    );
    expect(within(rail).getByRole("link", { name: "Stacks" })).toHaveAttribute(
      "href",
      "/w/1/stacks",
    );
  });

  it("uses the FileText icon for Docs and the Archive icon for Stacks", () => {
    const rail = renderRail();
    const icon = (name: string) => within(rail).getByRole("link", { name }).querySelector("svg");
    expect(icon("Docs")).toHaveClass("lucide-file-text");
    expect(icon("Stacks")).toHaveClass("lucide-archive");
  });

  it("marks only the active place as the current page", () => {
    const rail = renderRail("stacks");
    expect(within(rail).getByRole("link", { name: "Stacks" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(rail).getByRole("link", { name: "Docs" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("marks nothing as current when no place is active", () => {
    const rail = renderRail(null);
    for (const link of within(rail).getAllByRole("link")) {
      expect(link).not.toHaveAttribute("aria-current");
    }
  });

  it("tabs through Docs, Stacks, then the account", async () => {
    renderRail();
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("link", { name: "Docs" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "Stacks" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Account" })).toHaveFocus();
  });

  it("renders the account slot inside the rail", () => {
    const rail = renderRail();
    expect(within(rail).getByRole("button", { name: "Account" })).toBeInTheDocument();
  });

  describe("leaving", () => {
    function renderGuarded(canLeave?: () => boolean) {
      const router = createLinkRouter();
      render(
        <Rail active="docs" docsHref="/w/1/docs" stacksHref="/w/1/stacks" canLeave={canLeave} />,
        { wrapper: router.wrapper },
      );
      return router;
    }

    it("asks before following Stacks and stays when refused", async () => {
      const canLeave = vi.fn(() => false);
      const router = renderGuarded(canLeave);
      await userEvent.click(screen.getByRole("link", { name: "Stacks" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("follows the link when leaving is fine", async () => {
      const canLeave = vi.fn(() => true);
      const router = renderGuarded(canLeave);
      await userEvent.click(screen.getByRole("link", { name: "Docs" }));
      expect(canLeave).toHaveBeenCalledTimes(1);
      expect(router.push.mock.calls[0][0]).toBe("/w/1/docs");
    });

    // A modified click opens a new tab: nothing on this page is lost.
    it("doesn't ask for a Ctrl or Cmd click", async () => {
      const canLeave = vi.fn(() => false);
      renderGuarded(canLeave);
      const user = userEvent.setup();
      const stacks = screen.getByRole("link", { name: "Stacks" });
      // jsdom can't open a tab; stop the default so it doesn't try.
      stacks.addEventListener("click", (event) => event.preventDefault());
      await user.keyboard("{Control>}");
      await user.click(stacks);
      await user.keyboard("{/Control}{Meta>}");
      await user.click(stacks);
      await user.keyboard("{/Meta}");
      expect(canLeave).not.toHaveBeenCalled();
    });

    it("works as before without canLeave", async () => {
      const router = renderGuarded();
      await userEvent.click(screen.getByRole("link", { name: "Stacks" }));
      expect(router.push.mock.calls[0][0]).toBe("/w/1/stacks");
    });
  });
});
