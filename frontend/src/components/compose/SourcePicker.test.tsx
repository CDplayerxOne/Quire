import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { SourcePicker } from "./SourcePicker";

const SOURCES = [
  { id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 12 },
  { id: "s2", title: "Textbook ch. 9", kind: "text", chunk_count: 30 },
];

function serveSources(sources: unknown[] | Response = SOURCES) {
  server.use(
    http.get("*/api/backend/workspaces/w1/stacks", () =>
      sources instanceof Response ? sources : HttpResponse.json(sources),
    ),
  );
}

function Picker({ initial = [] as string[] }) {
  const [picked, setPicked] = useState(initial);
  return (
    <>
      <SourcePicker workspaceId="w1" picked={picked} onChange={setPicked} />
      <output aria-label="Picked">{picked.join(",")}</output>
    </>
  );
}

describe("SourcePicker", () => {
  it("lists the workspace's sources as toggles", async () => {
    serveSources();
    renderWithQuery(<Picker />);

    const group = await screen.findByRole("group", { name: "Sources" });
    const first = within(group).getByRole("button", { name: /Lecture 7 slides/ });
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(first).toHaveTextContent("PDF");
    expect(within(group).getByRole("button", { name: /Textbook ch\. 9/ })).toHaveTextContent(
      "Text",
    );
    expect(screen.getByText("Compose reads the sources you pick and searches the rest of Stacks.")).toBeInTheDocument();
  });

  it("shows a custom hint in place of Compose's", async () => {
    serveSources();
    renderWithQuery(
      <SourcePicker
        workspaceId="w1"
        picked={[]}
        onChange={() => {}}
        hint="Ask reads the sources you pick and searches the rest of Stacks."
      />,
    );

    expect(await screen.findByText("Ask reads the sources you pick and searches the rest of Stacks.")).toBeInTheDocument();
    expect(screen.queryByText("Compose reads the sources you pick and searches the rest of Stacks.")).not.toBeInTheDocument();
  });

  it("picks and unpicks with the keyboard", async () => {
    serveSources();
    const user = userEvent.setup();
    renderWithQuery(<Picker />);
    const first = await screen.findByRole("button", { name: /Lecture 7 slides/ });

    first.focus();
    await user.keyboard(" ");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Picked")).toHaveTextContent("s1");

    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("Picked")).toHaveTextContent("s1,s2");

    await user.tab({ shift: true });
    await user.keyboard("{Enter}");
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("Picked")).toHaveTextContent("s2");
  });

  it("stops at 20 picks", async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      id: `s${i + 1}`,
      title: `Source ${i + 1}`,
      kind: "text",
      chunk_count: 1,
    }));
    serveSources(many);
    renderWithQuery(<Picker initial={many.slice(0, 20).map((s) => s.id)} />);

    const last = await screen.findByRole("button", { name: /Source 21/ });
    expect(last).toBeDisabled();
    expect(screen.getByText("Pick up to 20 sources.")).toBeInTheDocument();
    // A picked one can still be unpicked, which frees a place.
    const first = screen.getByRole("button", { name: /Source 1\b/ });
    expect(first).toBeEnabled();
    await userEvent.click(first);
    expect(last).toBeEnabled();
    expect(screen.queryByText("Pick up to 20 sources.")).not.toBeInTheDocument();
  });

  it("says when Stacks is empty and links to it", async () => {
    serveSources([]);
    renderWithQuery(<Picker />);

    expect(await screen.findByText("Nothing in Stacks yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add sources in Stacks" })).toHaveAttribute(
      "href",
      "/stacks?workspace=w1",
    );
  });

  it("says while it loads", async () => {
    serveSources();
    renderWithQuery(<Picker />);
    expect(screen.getByText("Loading sources…")).toBeInTheDocument();
    await screen.findByRole("group", { name: "Sources" });
  });

  it("shows a load error with Try again", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/backend/workspaces/w1/stacks", () => {
        calls += 1;
        return calls === 1 ? HttpResponse.error() : HttpResponse.json(SOURCES);
      }),
    );
    renderWithQuery(<Picker />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your Stacks.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /Lecture 7 slides/ })).toBeInTheDocument();
  });
});
