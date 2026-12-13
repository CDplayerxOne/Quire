import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AccountButton } from "./AccountButton";
import { Rail } from "./Rail";

function renderRail(active: "docs" | "vault" | null = "docs") {
  render(
    <Rail
      active={active}
      docsHref="/w/1/docs"
      vaultHref="/w/1/vault"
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

  it("links Docs and Vault to the given places", () => {
    const rail = renderRail();
    expect(within(rail).getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "/w/1/docs",
    );
    expect(within(rail).getByRole("link", { name: "Vault" })).toHaveAttribute(
      "href",
      "/w/1/vault",
    );
  });

  it("marks only the active place as the current page", () => {
    const rail = renderRail("vault");
    expect(within(rail).getByRole("link", { name: "Vault" })).toHaveAttribute(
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

  it("tabs through Docs, Vault, then the account", async () => {
    renderRail();
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("link", { name: "Docs" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "Vault" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Account" })).toHaveFocus();
  });

  it("renders the account slot inside the rail", () => {
    const rail = renderRail();
    expect(within(rail).getByRole("button", { name: "Account" })).toBeInTheDocument();
  });
});
