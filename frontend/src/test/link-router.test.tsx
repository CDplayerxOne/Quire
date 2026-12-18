import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Link from "next/link";
import { describe, expect, it, vi } from "vitest";

import { createLinkRouter } from "./link-router";

describe("createLinkRouter", () => {
  it("lets a link's onNavigate run, then records where it went", async () => {
    const router = createLinkRouter();
    const onNavigate = vi.fn();
    render(
      <Link href="/somewhere" onNavigate={onNavigate}>
        Go
      </Link>,
      { wrapper: router.wrapper },
    );
    await userEvent.click(screen.getByRole("link", { name: "Go" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push.mock.calls[0][0]).toBe("/somewhere");
  });

  it("doesn't navigate when onNavigate prevents it", async () => {
    const router = createLinkRouter();
    render(
      <Link href="/somewhere" onNavigate={(e) => e.preventDefault()}>
        Go
      </Link>,
      { wrapper: router.wrapper },
    );
    await userEvent.click(screen.getByRole("link", { name: "Go" }));
    expect(router.push).not.toHaveBeenCalled();
  });
});
