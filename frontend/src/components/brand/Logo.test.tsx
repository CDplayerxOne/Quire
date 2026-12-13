import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Logo } from "./Logo";

function ringStrokeWidth(svg: Element): number {
  const ring = svg.querySelector("circle");
  if (!ring) throw new Error("logo has no ring");
  return Number(ring.getAttribute("stroke-width"));
}

describe("Logo", () => {
  it("renders an image named Quire", () => {
    render(<Logo />);
    const logo = screen.getByRole("img", { name: "Quire" });
    expect(logo).toHaveAttribute("width", "30");
    expect(logo).toHaveAttribute("height", "30");
  });

  it("takes a custom size and label", () => {
    render(<Logo size={48} label="Quire home" />);
    const logo = screen.getByRole("img", { name: "Quire home" });
    expect(logo).toHaveAttribute("width", "48");
  });

  it("gives each logo its own mask so two on a page don't clash", () => {
    render(
      <>
        <Logo label="First" />
        <Logo label="Second" />
      </>,
    );
    const ids = ["First", "Second"].map((name) => {
      const mask = screen.getByRole("img", { name }).querySelector("mask");
      return mask?.id;
    });
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
      const ring = document.getElementById(id!)?.closest("svg")?.querySelector("circle");
      expect(ring).toHaveAttribute("mask", `url(#${id})`);
    }
  });

  it("thickens the ring at small sizes", () => {
    render(
      <>
        <Logo size={16} label="Favicon" />
        <Logo size={24} label="Small" />
        <Logo size={30} label="Rail" />
      </>,
    );
    const width = (name: string) => ringStrokeWidth(screen.getByRole("img", { name }));
    expect(width("Favicon")).toBe(5.5);
    expect(width("Small")).toBe(4.5);
    expect(width("Rail")).toBe(4);
  });

  it("takes its colours from theme tokens, not hex values", () => {
    render(<Logo />);
    const logo = screen.getByRole("img", { name: "Quire" });
    for (const element of logo.querySelectorAll("*")) {
      for (const attribute of ["fill", "stroke"]) {
        expect(element.getAttribute(attribute) ?? "").not.toMatch(/#[0-9a-f]{3,8}/i);
      }
    }
    expect(logo.querySelector("circle")).toHaveAttribute("stroke", "currentColor");
    expect(logo.getAttribute("class")).toContain("text-fg");
    expect(logo.querySelector(":scope > path")?.getAttribute("class")).toContain(
      "fill-accent",
    );
  });
});
