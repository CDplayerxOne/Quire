import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { DocEditor, type DocDraft } from "./DocEditor";

const DRAFT: DocDraft = {
  title: "Notes",
  blocks: [
    { id: "b1", type: "text", markdown: "One" },
    { id: "b2", type: "widget", widget: "quiz", props: {} },
    { id: "b3", type: "text", markdown: "Two" },
  ],
};

function Harness({ onChange }: { onChange: (draft: DocDraft) => void }) {
  const [draft, setDraft] = useState(DRAFT);
  return (
    <DocEditor
      draft={draft}
      titleError={null}
      onChange={(next) => {
        setDraft(next);
        onChange(next);
      }}
    />
  );
}

describe("DocEditor", () => {
  it("labels a field for the title and one per text block, in order", () => {
    render(<DocEditor draft={DRAFT} titleError={null} onChange={vi.fn()} />);
    expect(screen.getAllByRole("textbox")).toHaveLength(3);
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Notes");
    expect(screen.getByRole("textbox", { name: "Text block 1" })).toHaveValue("One");
    expect(screen.getByRole("textbox", { name: "Text block 2" })).toHaveValue("Two");
    expect(screen.getByText("This widget can't be shown yet.")).toBeInTheDocument();
  });

  it("changes only the edited block's markdown, keeping every block's id and fields", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Text block 2" }), "!");
    expect(onChange).toHaveBeenLastCalledWith({
      title: "Notes",
      blocks: [
        { id: "b1", type: "text", markdown: "One" },
        { id: "b2", type: "widget", widget: "quiz", props: {} },
        { id: "b3", type: "text", markdown: "Two!" },
      ],
    });
  });

  it("limits a block to the API's 200,000 characters", () => {
    render(<DocEditor draft={DRAFT} titleError={null} onChange={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Text block 1" })).toHaveAttribute(
      "maxLength",
      "200000",
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("maxLength", "200");
  });

  it("shows a title error as the title's description", () => {
    render(<DocEditor draft={DRAFT} titleError="Give the doc a title." onChange={vi.fn()} />);
    const title = screen.getByRole("textbox", { name: "Title" });
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveAccessibleDescription("Give the doc a title.");
  });
});
