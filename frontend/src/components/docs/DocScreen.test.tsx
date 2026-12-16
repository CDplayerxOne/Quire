import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { DocScreen } from "./DocScreen";
import type { Doc } from "./docs-api";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

const push = vi.fn();
const replace = vi.fn();

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ push, replace } as unknown as ReturnType<
    typeof useRouter
  >);
});

const DOC_ID = "d1";

const DOC: Doc = {
  id: DOC_ID,
  workspace_id: "w2",
  title: "Virtual memory",
  revision: 3,
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  blocks: [
    { id: "b1", type: "text", markdown: "# Paging\n\nPages map to *frames*." },
    { id: "b2", type: "image", src: "https://example.com/tlb.png", alt: "A TLB lookup" },
    { id: "b3", type: "widget", widget: "address-split", props: { bits: 32 } },
    { id: "b4", type: "text", markdown: "## The TLB\n\nA small cache." },
  ],
};

function serve(doc: Doc = DOC) {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([
        { id: 1, public_id: "w1", user_id: 9, name: "Course notes" },
        { id: 2, public_id: "w2", user_id: 9, name: "Operating systems" },
      ]),
    ),
    http.get(`*/api/backend/docs/${DOC_ID}`, () => HttpResponse.json(doc)),
  );
}

function renderDoc(props: { startEditing?: boolean } = {}) {
  return renderWithQuery(
    <DocScreen docId={DOC_ID} accountName="Sam Lee" startEditing={props.startEditing ?? false} />,
  );
}

describe("DocScreen, reading", () => {
  it("shows the doc in read mode", async () => {
    serve();
    renderDoc();

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Virtual memory");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: "Paging" })).toBeInTheDocument();
    expect(screen.getByText("frames").tagName).toBe("EM");
    expect(screen.getByRole("img", { name: "A TLB lookup" })).toHaveAttribute(
      "src",
      "https://example.com/tlb.png",
    );
    expect(screen.getByText("This widget can't be shown yet.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "The TLB" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("puts the doc in its workspace's frame", async () => {
    serve();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("button", { name: "Operating systems" })).toBeInTheDocument();
    expect(within(banner).getByText("Virtual memory")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "/docs?workspace=w2",
    );
  });

  it("says when a doc is empty", async () => {
    serve({ ...DOC, blocks: [{ id: "b1", type: "text", markdown: "  \n" }] });
    renderDoc();
    expect(await screen.findByText("This doc is empty.")).toBeInTheDocument();
  });

  it("says when a doc doesn't exist", async () => {
    serve();
    server.use(
      http.get(`*/api/backend/docs/${DOC_ID}`, () =>
        HttpResponse.json({ detail: "Doc not found" }, { status: 404 }),
      ),
    );
    renderDoc();
    expect(
      await screen.findByText("This doc doesn't exist, or you don't have access to it."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to docs" })).toHaveAttribute("href", "/docs");
  });

  it("explains a failed load and tries again", async () => {
    let calls = 0;
    serve();
    server.use(
      http.get(`*/api/backend/docs/${DOC_ID}`, () => {
        calls += 1;
        return calls === 1 ? HttpResponse.error() : HttpResponse.json(DOC);
      }),
    );
    renderDoc();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load this doc.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Virtual memory");
  });

  it("creates a new doc in the same workspace", async () => {
    serve();
    server.use(
      http.post("*/api/backend/workspaces/w2/docs", () =>
        HttpResponse.json({ ...DOC, id: "new1", title: "Untitled doc" }, { status: 201 }),
      ),
    );
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new1?edit=1"));
  });
});
