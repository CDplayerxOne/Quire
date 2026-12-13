import { readFileSync } from "node:fs";
// node:url's URL, because jsdom replaces the global one in this environment.
import { URL as NodeURL, fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { twMerge } from "tailwind-merge";
import { describe, expect, it, vi } from "vitest";

import { Button, buttonVariants } from "./button";

describe("Button", () => {
  it("is a button named by its text", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>New doc</Button>);
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is named by aria-label when it only holds an icon", () => {
    render(
      <Button size="icon" aria-label="Close">
        <svg aria-hidden="true" />
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("renders its child as a link with asChild", () => {
    render(
      <Button asChild variant="secondary">
        <a href="/docs">Open docs</a>
      </Button>,
    );
    expect(screen.getByRole("link", { name: "Open docs" })).toHaveAttribute(
      "href",
      "/docs",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("can't be activated while disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Publish
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Publish" });
    expect(button).toBeDisabled();
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("still renders the legacy RE:ZERO variant names", () => {
    render(
      <>
        <Button variant="default">Old primary</Button>
        <Button variant="outline">Old outline</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Old primary" }).className).toBe(
      buttonVariants({ variant: "primary" }),
    );
    expect(screen.getByRole("button", { name: "Old outline" }).className).toBe(
      buttonVariants({ variant: "secondary" }),
    );
  });
});

describe("buttonVariants", () => {
  // Colour names the Quire theme defines in globals.css (@theme --color-*).
  const globalsCss = readFileSync(
    fileURLToPath(new NodeURL("../../app/globals.css", import.meta.url)),
    "utf8",
  );
  const themeColours = new Set(
    [...globalsCss.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]),
  );
  // RE:ZERO aliases are not Quire tokens; new components mustn't use them.
  themeColours.delete("background");
  themeColours.delete("foreground");
  const keywords = new Set(["transparent", "current", "inherit"]);
  const notColours =
    /^(\d|xs$|sm$|base$|lg$|xl$|\dxl$|left$|right$|center$|offset|none$|solid$|dashed$|hidden$)/;

  const variants = ["primary", "secondary", "ghost", "destructive"] as const;
  const sizes = ["default", "lg", "icon"] as const;

  it("returns classes that don't conflict, so links can use it without cn()", () => {
    for (const variant of variants) {
      for (const size of sizes) {
        const classes = buttonVariants({ variant, size });
        expect(twMerge(classes), `${variant}/${size}`).toBe(classes);
      }
    }
  });

  it("makes icon buttons round", () => {
    const classes = buttonVariants({ size: "icon" }).split(/\s+/);
    expect(classes).toContain("rounded-full");
    expect(classes).not.toContain("rounded-lg");
  });

  it("uses only Quire colour tokens in every variant and size", () => {
    for (const variant of variants) {
      for (const size of sizes) {
        const classes = buttonVariants({ variant, size }).split(/\s+/);
        for (const cls of classes) {
          const utility = cls.slice(cls.lastIndexOf(":") + 1);
          const match = /^(?:bg|text|border|ring|outline|fill|stroke)-(.+)$/.exec(
            utility,
          );
          if (!match) continue;
          const name = match[1].split("/")[0];
          if (notColours.test(name)) continue;
          expect(
            themeColours.has(name) || keywords.has(name),
            `${variant}/${size}: ${cls}`,
          ).toBe(true);
        }
      }
    }
  });
});
