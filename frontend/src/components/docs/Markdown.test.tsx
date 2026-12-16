import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("shifts headings down a level so the doc title stays the only h1", () => {
    render(<Markdown>{"# Top\n\n## Section\n\n###### Smallest"}</Markdown>);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Top" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Section" })).toBeInTheDocument();
    // There's no h7: the smallest heading stays an h6.
    expect(screen.getByRole("heading", { level: 6, name: "Smallest" })).toBeInTheDocument();
  });

  it("renders emphasis, lists, links and code", () => {
    const { container } = render(
      <Markdown>
        {"Some *soft* and **strong** text with `code`.\n\n- one\n- two\n\n1. first\n\n[Docs](https://example.com/docs)\n\n```\nlet x = 1;\n```"}
      </Markdown>,
    );
    expect(container.querySelector("em")).toHaveTextContent("soft");
    expect(container.querySelector("strong")).toHaveTextContent("strong");
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "one",
      "two",
      "first",
    ]);
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "https://example.com/docs",
    );
    expect(container.querySelector("pre code")).toHaveTextContent("let x = 1;");
    expect(container.querySelector("p code")).toHaveTextContent("code");
  });

  it("renders GitHub-flavoured tables and strikethrough", () => {
    const { container } = render(
      <Markdown>{"| Name | Size |\n| --- | --- |\n| TLB | 64 |\n\n~~old~~"}</Markdown>,
    );
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Name",
      "Size",
    ]);
    expect(within(table).getByRole("cell", { name: "TLB" })).toBeInTheDocument();
    expect(container.querySelector("del")).toHaveTextContent("old");
  });

  it("never renders raw HTML", () => {
    const { container } = render(
      <Markdown>
        {'Hi <img src="x" onerror="alert(1)"> there\n\n<script>alert(1)</script>\n\n<b>bold</b>'}
      </Markdown>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.innerHTML).not.toContain("onerror");
  });

  it("shows only https images, fitted to the column, and keeps other images' alt text", () => {
    render(
      <Markdown>
        {"![Chart](https://example.com/c.png)\n\n![Pixel](http://example.com/p.png)\n\n![Local](/api/backend/me)"}
      </Markdown>,
    );
    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute("src", "https://example.com/c.png");
    expect(images[0]).toHaveAccessibleName("Chart");
    expect(images[0]).toHaveClass("max-w-full");
    expect(screen.getByText("Pixel")).toBeInTheDocument();
    expect(screen.getByText("Local")).toBeInTheDocument();
  });

  it("drops javascript: links", () => {
    render(<Markdown>{"[click](javascript:alert(1)) and [ok](/docs)"}</Markdown>);
    const links = screen.queryAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/docs"]);
    expect(screen.getByText("click")).toBeInTheDocument();
  });
});
