import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LEAVE_MESSAGE } from "@/components/shell/leave-guard";
import { ASK_ANSWER, askEvents } from "@/test/ask-fixtures";
import { createLinkRouter } from "@/test/link-router";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import type { ProposedChange } from "@/components/compose/compose-api";

import { DocScreen } from "./DocScreen";
import type { Doc } from "./docs-api";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(),
  usePathname: () => "/docs/d1",
}));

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

type Patch = { title: string; blocks: unknown[]; revision: number };

/** Answers PATCH with the edits applied and the revision bumped; records each body. */
function servePatch(respond?: (body: Patch) => Response | undefined) {
  const bodies: Patch[] = [];
  let revision = DOC.revision;
  server.use(
    http.patch(`*/api/backend/docs/${DOC_ID}`, async ({ request }) => {
      const body = (await request.json()) as Patch;
      bodies.push(body);
      const custom = respond?.(body);
      if (custom) return custom;
      revision += 1;
      return HttpResponse.json({ ...DOC, title: body.title, blocks: body.blocks, revision });
    }),
  );
  return bodies;
}

async function startEditing() {
  serve();
  renderDoc();
  await screen.findByRole("heading", { level: 1 });
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
}

const firstBlock = () => screen.getByRole("textbox", { name: "Text block 1" });
const saveButton = () => screen.getByRole("button", { name: "Save" });

describe("DocScreen, editing", () => {
  it("turns on editing with a field for the title and one per text block", async () => {
    await startEditing();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Virtual memory");
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*.");
    expect(screen.getByRole("textbox", { name: "Text block 2" })).toHaveValue(
      "## The TLB\n\nA small cache.",
    );
    // Images and widgets stay as they read.
    expect(screen.getByRole("img", { name: "A TLB lookup" })).toBeInTheDocument();
    expect(screen.getByText("This widget can't be shown yet.")).toBeInTheDocument();
  });

  it("starts with Edit off", async () => {
    serve();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("saves with the revision it loaded, keeping block ids, order and other blocks", async () => {
    const bodies = servePatch();
    await startEditing();
    await userEvent.clear(firstBlock());
    await userEvent.type(firstBlock(), "Changed");
    await userEvent.click(saveButton());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      title: "Virtual memory",
      revision: 3,
      blocks: [
        { id: "b1", type: "text", markdown: "Changed" },
        { id: "b2", type: "image", src: "https://example.com/tlb.png", alt: "A TLB lookup" },
        { id: "b3", type: "widget", widget: "address-split", props: { bits: 32 } },
        { id: "b4", type: "text", markdown: "## The TLB\n\nA small cache." },
      ],
    });
  });

  it("uses the new revision for the next save", async () => {
    const bodies = servePatch();
    await startEditing();
    await userEvent.type(firstBlock(), " one");
    await userEvent.click(saveButton());
    await screen.findByText("Saved");
    await userEvent.type(firstBlock(), " two");
    await userEvent.click(saveButton());

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies.map((b) => b.revision)).toEqual([3, 4]);
  });

  it("enables Save only after a change, then says Unsaved changes and Saved", async () => {
    servePatch();
    await startEditing();
    const status = screen.getByRole("status");
    expect(saveButton()).toBeDisabled();
    expect(status).toHaveTextContent("");

    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "!");
    expect(saveButton()).toBeEnabled();
    expect(status).toHaveTextContent("Unsaved changes");

    await userEvent.click(saveButton());
    await waitFor(() => expect(status).toHaveTextContent("Saved"));
    expect(saveButton()).toBeDisabled();
    expect(screen.getByRole("banner")).toHaveTextContent("Virtual memory!");
  });

  it.each([
    ["Ctrl+S", { ctrlKey: true }],
    ["Cmd+S", { metaKey: true }],
  ])("saves with %s", async (_name, modifier) => {
    const bodies = servePatch();
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    const event = fireEvent.keyDown(firstBlock(), { key: "s", ...modifier });
    // fireEvent returns false when the default (the browser's Save page) was prevented.
    expect(event).toBe(false);
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it("turns Edit off after saving the changes first", async () => {
    const bodies = servePatch();
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "false"),
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText(/Pages map to/)).toHaveTextContent("Pages map to frames.!");
  });

  it("stays in edit mode when the save on turning Edit off fails", async () => {
    servePatch(() => HttpResponse.error());
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save. Check your connection and try again.",
    );
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*.!");
  });

  it("keeps the edits on a conflict and offers to reload the doc", async () => {
    servePatch(() =>
      HttpResponse.json(
        {
          detail:
            "This doc changed since you opened it. Reload to see the latest version.",
        },
        { status: 409 },
      ),
    );
    await startEditing();
    await userEvent.type(firstBlock(), " mine");
    await userEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This doc changed since you opened it. Reload to see the latest version.",
    );
    expect(alert).toHaveTextContent("Reloading replaces your unsaved changes.");
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*. mine");

    server.use(
      http.get(`*/api/backend/docs/${DOC_ID}`, () =>
        HttpResponse.json({
          ...DOC,
          revision: 5,
          blocks: [{ id: "b1", type: "text", markdown: "Theirs" }, ...DOC.blocks.slice(1)],
        }),
      ),
    );
    const bodies = servePatch();
    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));
    await waitFor(() => expect(firstBlock()).toHaveValue("Theirs"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].revision).toBe(5);
  });

  it("keeps the edits and says so when Reload doc fails", async () => {
    servePatch(() =>
      HttpResponse.json({ detail: "This doc changed since you opened it." }, { status: 409 }),
    );
    await startEditing();
    await userEvent.type(firstBlock(), " mine");
    await userEvent.click(saveButton());
    const alert = await screen.findByRole("alert");

    server.use(http.get(`*/api/backend/docs/${DOC_ID}`, () => HttpResponse.error()));
    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Couldn't reload the doc. Try again."),
    );
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*. mine");
  });

  it("asks a signed-out person to sign in again to save", async () => {
    servePatch(() => HttpResponse.json({ detail: "Your session ended." }, { status: 401 }));
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to save.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fdocs%2Fd1",
    );
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*.!");
  });

  it("explains a refused save", async () => {
    servePatch(() => HttpResponse.json({ detail: [{ msg: "bad" }] }, { status: 422 }));
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save this doc. Reload it and try again.",
    );
  });

  it("makes a blank title a field error and sends nothing", async () => {
    const bodies = servePatch();
    await startEditing();
    const title = screen.getByRole("textbox", { name: "Title" });
    await userEvent.clear(title);
    await userEvent.type(title, "   ");
    await userEvent.click(saveButton());

    expect(title).toHaveAccessibleDescription("Give the doc a title.");
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveFocus();
    expect(bodies).toHaveLength(0);
  });

  it("sends the title trimmed", async () => {
    const bodies = servePatch();
    await startEditing();
    const title = screen.getByRole("textbox", { name: "Title" });
    await userEvent.clear(title);
    await userEvent.type(title, "  Paging  ");
    await userEvent.click(saveButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].title).toBe("Paging");
  });

  it("opens in edit mode for a new doc and drops ?edit=1 from the address", async () => {
    serve();
    renderDoc({ startEditing: true });
    expect(await screen.findByRole("textbox", { name: "Title" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    expect(replace).toHaveBeenCalledWith("/docs/d1", { scroll: false });
  });

  it("warns before leaving with unsaved changes", async () => {
    servePatch();
    await startEditing();
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await userEvent.type(firstBlock(), "!");
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    await userEvent.click(saveButton());
    await screen.findByText("Saved");
    const saved = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(saved);
    expect(saved.defaultPrevented).toBe(false);
  });

  it("keeps the doc title as the page's only h1 while editing", async () => {
    await startEditing();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Virtual memory");
  });

  it("sends one save, not two, when Edit or Ctrl+S is pressed while saving", async () => {
    const bodies: Patch[] = [];
    let revision = DOC.revision;
    let release!: () => void;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(`*/api/backend/docs/${DOC_ID}`, async ({ request }) => {
        const body = (await request.json()) as Patch;
        bodies.push(body);
        await answered;
        // Like the API: a save from a revision that has moved on is a conflict.
        if (body.revision !== revision) {
          return HttpResponse.json({ detail: "This doc changed." }, { status: 409 });
        }
        revision += 1;
        return HttpResponse.json({ ...DOC, ...body, revision });
      }),
    );
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.keyDown(firstBlock(), { key: "s", ctrlKey: true });
    release();

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved"));
    expect(bodies).toHaveLength(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("can still edit and save when the workspaces don't load", async () => {
    serve();
    server.use(http.get("*/api/backend/workspaces", () => HttpResponse.error()));
    const bodies = servePatch();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it("hides Edit on phones, which are read-only", async () => {
    serve();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByRole("button", { name: "Edit" })).toHaveClass("max-sm:hidden");
  });
});

describe("DocScreen, leaving with unsaved changes", () => {
  /** Records every POST that would create a doc. */
  function serveNewDoc() {
    const posts: unknown[] = [];
    server.use(
      http.post("*/api/backend/workspaces/w2/docs", () => {
        posts.push(true);
        return HttpResponse.json({ ...DOC, id: "new1", title: "Untitled doc" }, { status: 201 });
      }),
    );
    return posts;
  }

  it("asks before New doc; cancelling creates nothing and keeps the edits", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const posts = serveNewDoc();
    await startEditing();
    await userEvent.type(firstBlock(), "!");

    await userEvent.click(screen.getByRole("button", { name: "New doc" }));

    expect(confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);
    expect(posts).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();
    expect(firstBlock()).toHaveValue("# Paging\n\nPages map to *frames*.!");
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");
  });

  it("creates the doc when leaving is confirmed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const posts = serveNewDoc();
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new1?edit=1"));
    expect(posts).toHaveLength(1);
  });

  it("asks before the rail leaves and stays when refused", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const router = createLinkRouter();
    const WithRouter = router.wrapper;
    serve();
    renderWithQuery(
      <WithRouter>
        <DocScreen docId={DOC_ID} accountName="Sam Lee" />
      </WithRouter>,
    );
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(screen.getByRole("link", { name: "Stacks" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("doesn't ask from read mode", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const posts = serveNewDoc();
    serve();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new1?edit=1"));
    expect(confirm).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
  });

  it("doesn't ask after saving", async () => {
    const confirm = vi.spyOn(window, "confirm");
    servePatch();
    const posts = serveNewDoc();
    await startEditing();
    await userEvent.type(firstBlock(), "!");
    await userEvent.click(saveButton());
    await screen.findByText("Saved");
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new1?edit=1"));
    expect(confirm).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
  });
});

describe("DocScreen, Compose", () => {
  function serveCompose() {
    serve();
    server.use(
      http.get("*/api/backend/workspaces/w2/stacks", () =>
        HttpResponse.json([{ id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 3 }]),
      ),
    );
  }

  const composeToggle = () => screen.getByRole("button", { name: "Compose" });
  const panel = () => screen.queryByRole("complementary", { name: "Compose" });

  async function openCompose() {
    serveCompose();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(composeToggle());
  }

  it("shows Compose in read mode only", async () => {
    serveCompose();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    const toggle = composeToggle();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("aria-controls", "compose-panel");
    // Wide screens only: the 400px panel doesn't fit beside the column below 1024px.
    expect(toggle).toHaveClass("max-lg:hidden");
    expect(panel()).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("button", { name: "Compose" })).not.toBeInTheDocument();
  });

  it("opening Compose focuses its prompt and closing returns focus to the toggle", async () => {
    await openCompose();
    expect(composeToggle()).toHaveAttribute("aria-pressed", "true");
    expect(panel()).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message Compose" })).toHaveFocus();
    // The doc stays readable beside it.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Virtual memory");
    expect(await screen.findByRole("button", { name: /Lecture 7 slides/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(panel()).not.toBeInTheDocument();
    expect(composeToggle()).toHaveFocus();
    expect(composeToggle()).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the toggle on narrow screens while the panel is open", async () => {
    await openCompose();
    // A window narrowed (or a tablet turned) below 1024px still shows how to close
    // Compose, and closing has somewhere to return focus.
    expect(composeToggle()).not.toHaveClass("max-lg:hidden");
    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(composeToggle()).toHaveClass("max-lg:hidden");
  });

  it("closes from the toggle too", async () => {
    await openCompose();
    await userEvent.click(composeToggle());
    expect(panel()).not.toBeInTheDocument();
  });

  it("Escape in the panel closes it", async () => {
    await openCompose();
    await userEvent.keyboard("{Escape}");
    expect(panel()).not.toBeInTheDocument();
    expect(composeToggle()).toHaveFocus();
  });

  it("Edit is disabled while Compose is open", async () => {
    await openCompose();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled();
  });

  it("asks before closing while Compose is working", async () => {
    let aborted = false;
    server.use(
      http.post(`*/api/backend/docs/${DOC_ID}/compose/stream`, ({ request }) => {
        request.signal.addEventListener("abort", () => {
          aborted = true;
        });
        // Never ends on its own.
        return new HttpResponse(new ReadableStream(), {
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );
    await openCompose();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.type(screen.getByRole("textbox", { name: "Message Compose" }), "Add a summary");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Reading the doc and your sources…");

    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(confirm).toHaveBeenCalledWith(
      "Close Compose while it's working? It will still finish on your API key, but you won't see its changes here.",
    );
    expect(panel()).toBeInTheDocument();
    expect(screen.getByText("Reading the doc and your sources…")).toBeInTheDocument();

    confirm.mockReturnValue(true);
    await userEvent.click(composeToggle());
    expect(panel()).not.toBeInTheDocument();
    await waitFor(() => expect(aborted).toBe(true));
  });

  it("doesn't ask when nothing is running", async () => {
    const confirm = vi.spyOn(window, "confirm");
    await openCompose();
    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("starts a new session when it's opened again", async () => {
    const sent: { session_id?: string | null }[] = [];
    server.use(
      http.post(`*/api/backend/docs/${DOC_ID}/compose/stream`, async ({ request }) => {
        sent.push((await request.json()) as { session_id?: string | null });
        return new HttpResponse(
          'event: done\ndata: {"session":{"id":"cs1","doc_id":"d1","created_at":"","updated_at":""},"message":"Done.","changes":[]}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    await openCompose();
    await userEvent.type(screen.getByRole("textbox", { name: "Message Compose" }), "One");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Done.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    await userEvent.click(composeToggle());
    expect(screen.queryByText("Done.")).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Message Compose" }), "Two");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((s) => s.session_id)).toEqual([null, null]);
  });
});

describe("DocScreen, reviewing Compose's changes", () => {
  const STALE = "This doc changed since you opened it. Reload to see the latest version.";
  const NO_LONGER_FITS = "This change no longer fits the doc. Reject it, or ask Compose again.";
  const ALREADY = "This change was already accepted or rejected.";

  function proposed(position: number, summary: string, change: ProposedChange["change"]) {
    return {
      id: `pc${position + 1}`,
      session_id: "cs1",
      doc_id: DOC_ID,
      position,
      kind: change.kind,
      change,
      summary,
      prompt: "Tighten it",
      status: "proposed",
      base_revision: 3,
      created_at: "2026-12-23T10:00:00Z",
      decided_at: null,
    } as ProposedChange;
  }

  const CHANGES: ProposedChange[] = [
    proposed(0, "Define a frame", {
      kind: "edit_text",
      anchor: { block_id: "b1", start: 24, end: 30, quote: "frames", prefix: "", suffix: "" },
      markdown: "page frames",
    }),
    proposed(1, "Explain the lookup", {
      kind: "insert_block",
      after_block_id: "b2",
      block: { id: "nb1", type: "text", markdown: "The TLB is checked first." },
    }),
    proposed(2, "Drop the widget", { kind: "delete_block", block_id: "b3" }),
  ];

  /** Applies a change the way the server would, closely enough for the screen. */
  function applied(doc: Doc, change: ProposedChange): Doc {
    let blocks = doc.blocks;
    if (change.change.kind === "edit_text") {
      const { anchor, markdown } = change.change;
      blocks = blocks.map((b) =>
        b.id === anchor.block_id && b.type === "text"
          ? { ...b, markdown: b.markdown.replace(anchor.quote, markdown) }
          : b,
      );
    } else if (change.change.kind === "insert_block") {
      const { after_block_id, block } = change.change;
      const at = after_block_id === null ? 0 : blocks.findIndex((b) => b.id === after_block_id) + 1;
      blocks = [...blocks.slice(0, at), block, ...blocks.slice(at)];
    } else {
      const { block_id } = change.change;
      blocks = blocks.filter((b) => b.id !== block_id);
    }
    return { ...doc, blocks, revision: doc.revision + 1 };
  }

  type Answer = { status: number; detail: string } | undefined;

  /**
   * Serves the doc, Stacks, a stream that proposes `changes`, and the
   * decision routes. `answer` can refuse a decision; otherwise it succeeds.
   */
  function serveReview(
    options: {
      changes?: ProposedChange[];
      answer?: (decision: "accept" | "reject", id: string, call: number) => Answer;
    } = {},
  ) {
    const { changes = CHANGES, answer = () => undefined } = options;
    let current: Doc = DOC;
    const log = { accepted: [] as { id: string; revision: number }[], rejected: [] as string[], docReads: 0 };
    let calls = 0;
    server.use(
      http.get("*/api/backend/workspaces", () =>
        HttpResponse.json([{ id: 2, public_id: "w2", user_id: 9, name: "Operating systems" }]),
      ),
      http.get(`*/api/backend/docs/${DOC_ID}`, () => {
        log.docReads += 1;
        return HttpResponse.json(current);
      }),
      http.get("*/api/backend/workspaces/w2/stacks", () => HttpResponse.json([])),
      http.post(`*/api/backend/docs/${DOC_ID}/compose/stream`, () => {
        const body = `event: done\ndata: ${JSON.stringify({
          session: { id: "cs1", doc_id: DOC_ID, created_at: "", updated_at: "" },
          message: "I've proposed three changes.",
          changes,
        })}\n\n`;
        return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
      }),
      http.post("*/api/backend/compose/changes/:id/accept", async ({ request, params }) => {
        const id = String(params.id);
        const { revision } = (await request.json()) as { revision: number };
        log.accepted.push({ id, revision });
        const refused = answer("accept", id, ++calls);
        if (refused) return HttpResponse.json({ detail: refused.detail }, { status: refused.status });
        const change = changes.find((c) => c.id === id)!;
        current = applied(current, change);
        return HttpResponse.json({ doc: current, change: { ...change, status: "accepted" } });
      }),
      http.post("*/api/backend/compose/changes/:id/reject", ({ params }) => {
        const id = String(params.id);
        log.rejected.push(id);
        const refused = answer("reject", id, ++calls);
        if (refused) return HttpResponse.json({ detail: refused.detail }, { status: refused.status });
        const change = changes.find((c) => c.id === id)!;
        return HttpResponse.json({ ...change, status: "rejected" });
      }),
    );
    return log;
  }

  const card = (n: number) => screen.getByRole("group", { name: new RegExp(`^Change ${n}: `) });
  const queryCard = (n: number) =>
    screen.queryByRole("group", { name: new RegExp(`^Change ${n}: `) });
  const promptBox = () => screen.getByRole("textbox", { name: "Message Compose" });
  const banner = () => screen.getByRole("banner");

  async function propose() {
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Compose" }));
    await userEvent.type(promptBox(), "Tighten it");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("I've proposed three changes.");
  }

  function follows(a: Element, b: Element) {
    return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  it("cards appear below the blocks they change", async () => {
    serveReview();
    await propose();

    const paging = screen.getByRole("heading", { level: 2, name: "Paging" });
    const image = screen.getByRole("img", { name: "A TLB lookup" });
    // The first is the widget itself; its removal card shows it again, dimmed.
    const [widget] = screen.getAllByText("This widget can't be shown yet.");
    expect(within(card(3)).getByText("Removes this widget.")).toBeInTheDocument();
    const tlb = screen.getByRole("heading", { level: 3, name: "The TLB" });
    expect(card(1)).toHaveAccessibleName("Change 1: edit text");
    expect(card(2)).toHaveAccessibleName("Change 2: new text block");
    expect(card(3)).toHaveAccessibleName("Change 3: remove block");
    // Each card sits after its block and before the next one.
    expect(follows(paging, card(1)) && follows(card(1), image)).toBe(true);
    expect(follows(image, card(2)) && follows(card(2), widget)).toBe(true);
    expect(follows(widget, card(3)) && follows(card(3), tlb)).toBe(true);
    // The doc itself still reads as it is.
    expect(screen.getByRole("article")).toHaveTextContent("Pages map to frames.");
  });

  it("puts an insert at the top above the first block", async () => {
    serveReview({
      changes: [
        proposed(0, "Add an intro", {
          kind: "insert_block",
          after_block_id: null,
          block: { id: "nb1", type: "text", markdown: "An intro." },
        }),
      ],
    });
    await propose();
    expect(follows(card(1), screen.getByRole("heading", { level: 2, name: "Paging" }))).toBe(true);
    expect(follows(screen.getByRole("heading", { level: 1 }), card(1))).toBe(true);
  });

  it("Accept sends the doc's revision and shows the updated doc", async () => {
    const log = serveReview();
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));

    await waitFor(() => expect(queryCard(1)).not.toBeInTheDocument());
    expect(log.accepted).toEqual([{ id: "pc1", revision: 3 }]);
    expect(screen.getByRole("article")).toHaveTextContent("Pages map to page frames.");
    expect(card(2)).toBeInTheDocument();
  });

  it("Accept all accepts in order with each new revision", async () => {
    const log = serveReview();
    await propose();

    await userEvent.click(within(banner()).getByRole("button", { name: "Accept all" }));

    await waitFor(() => expect(log.accepted).toHaveLength(3));
    expect(log.accepted).toEqual([
      { id: "pc1", revision: 3 },
      { id: "pc2", revision: 4 },
      { id: "pc3", revision: 5 },
    ]);
    await waitFor(() => expect(queryCard(3)).not.toBeInTheDocument());
    expect(screen.getByText("The TLB is checked first.")).toBeInTheDocument();
    expect(screen.queryByText("This widget can't be shown yet.")).not.toBeInTheDocument();
    expect(await screen.findByText("Accepted 3 changes.")).toBeInTheDocument();
  });

  it("Accept all stops at the first failure and says why", async () => {
    const log = serveReview({
      answer: (_, id) => (id === "pc2" ? { status: 500, detail: "boom" } : undefined),
    });
    await propose();

    await userEvent.click(within(banner()).getByRole("button", { name: "Accept all" }));

    expect(await screen.findByText("Couldn't accept this change. Try again.")).toBeInTheDocument();
    expect(log.accepted.map((a) => a.id)).toEqual(["pc1", "pc2"]);
    expect(queryCard(1)).not.toBeInTheDocument();
    expect(card(2)).toBeInTheDocument();
    expect(card(3)).toBeInTheDocument();
    expect(screen.getByRole("article")).toHaveTextContent("Pages map to page frames.");
  });

  it("Accept all stops at a change the server refuses, and goes past it next time", async () => {
    const log = serveReview({
      answer: (decision, id) =>
        decision === "accept" && id === "pc2" ? { status: 409, detail: NO_LONGER_FITS } : undefined,
    });
    await propose();

    await userEvent.click(within(banner()).getByRole("button", { name: "Accept all" }));

    expect(await within(card(2)).findByText(NO_LONGER_FITS)).toBeInTheDocument();
    expect(log.accepted.map((a) => a.id)).toEqual(["pc1", "pc2"]);
    expect(card(3)).toBeInTheDocument();
    // Focus goes to the card that stopped the batch, which says why.
    await waitFor(() => expect(card(2)).toHaveFocus());
    expect(card(2)).toHaveAccessibleDescription(NO_LONGER_FITS);

    // Accept all again doesn't send the refused change a second time.
    await userEvent.click(within(banner()).getByRole("button", { name: "Accept all" }));
    await waitFor(() => expect(queryCard(3)).not.toBeInTheDocument());
    expect(log.accepted.map((a) => a.id)).toEqual(["pc1", "pc2", "pc3"]);
    expect(card(2)).toBeInTheDocument();
    // Only the refused change is left, so there's nothing more to accept.
    expect(within(banner()).getByRole("button", { name: "Accept all" })).toBeDisabled();
    expect(within(banner()).getByRole("button", { name: "Reject all" })).toBeEnabled();
  });

  it("keeps focus on a refused change's card when its Accept goes away", async () => {
    serveReview({ answer: () => ({ status: 409, detail: NO_LONGER_FITS }) });
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));

    await within(card(1)).findByText(NO_LONGER_FITS);
    await waitFor(() => expect(card(1)).toHaveFocus());
  });

  it("Reject all rejects every pending change in order", async () => {
    const log = serveReview();
    await propose();

    await userEvent.click(within(banner()).getByRole("button", { name: "Reject all" }));

    await waitFor(() => expect(log.rejected).toEqual(["pc1", "pc2", "pc3"]));
    expect(await screen.findByText("Rejected 3 changes.")).toBeInTheDocument();
    expect(queryCard(1)).not.toBeInTheDocument();
    expect(log.accepted).toEqual([]);
  });

  it("Reject removes the card and leaves the doc", async () => {
    const log = serveReview();
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Reject change 1" }));

    await waitFor(() => expect(queryCard(1)).not.toBeInTheDocument());
    expect(log.rejected).toEqual(["pc1"]);
    expect(screen.getByRole("article")).toHaveTextContent("Pages map to frames.");
    expect(log.docReads).toBe(1);
  });

  it("a stale revision offers Reload doc", async () => {
    const log = serveReview({
      answer: (_, __, call) => (call === 1 ? { status: 409, detail: STALE } : undefined),
    });
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(STALE);
    expect(card(1)).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));
    await waitFor(() => expect(log.docReads).toBe(2));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));
    await waitFor(() => expect(queryCard(1)).not.toBeInTheDocument());
  });

  it("a change that no longer fits keeps its card with the server's message", async () => {
    serveReview({ answer: () => ({ status: 409, detail: NO_LONGER_FITS }) });
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));

    expect(await within(card(1)).findByText(NO_LONGER_FITS)).toBeInTheDocument();
    expect(within(card(1)).queryByRole("button", { name: "Accept change 1" })).not.toBeInTheDocument();
    expect(within(card(1)).getByRole("button", { name: "Reject change 1" })).toBeEnabled();
    const panel = screen.getByRole("complementary", { name: "Compose" });
    expect(within(panel).getByRole("button", { name: /^1\. Define a frame/ })).toHaveTextContent(
      "Doesn't fit",
    );
  });

  it("an already decided change syncs from the session", async () => {
    serveReview({ answer: () => ({ status: 409, detail: ALREADY }) });
    server.use(
      http.get("*/api/backend/compose/sessions/cs1", () =>
        HttpResponse.json({
          session: { id: "cs1", doc_id: DOC_ID, created_at: "", updated_at: "" },
          changes: [
            { ...CHANGES[0], status: "accepted" },
            CHANGES[1],
            { ...CHANGES[2], status: "rejected" },
          ],
        }),
      ),
    );
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));

    await waitFor(() => expect(queryCard(1)).not.toBeInTheDocument());
    expect(queryCard(3)).not.toBeInTheDocument();
    expect(card(2)).toBeInTheDocument();
    const panel = screen.getByRole("complementary", { name: "Compose" });
    expect(within(panel).getByText(/^1\. Define a frame/).closest("li")).toHaveTextContent("Accepted");
    expect(within(panel).getByText(/^3\. Drop the widget/).closest("li")).toHaveTextContent("Rejected");
  });

  it("drops a change that's gone and says so", async () => {
    serveReview({ answer: () => ({ status: 404, detail: "Change not found" }) });
    await propose();

    await userEvent.click(within(card(2)).getByRole("button", { name: "Accept change 2" }));

    expect(await screen.findByText("This change is gone.")).toBeInTheDocument();
    expect(queryCard(2)).not.toBeInTheDocument();
    expect(card(1)).toBeInTheDocument();
  });

  it("asks a signed-out person to sign in again", async () => {
    serveReview({ answer: () => ({ status: 401, detail: "Not authenticated" }) });
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Reject change 1" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to review changes.");
    expect(card(1)).toBeInTheDocument();
  });

  it("focus moves to the next change, then to the prompt", async () => {
    serveReview();
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));
    await waitFor(() => expect(card(2)).toHaveFocus());
    await userEvent.click(within(card(3)).getByRole("button", { name: "Reject change 3" }));
    // The next pending one after it, or the first when it was the last.
    await waitFor(() => expect(card(2)).toHaveFocus());
    await userEvent.click(within(card(2)).getByRole("button", { name: "Reject change 2" }));
    await waitFor(() => expect(promptBox()).toHaveFocus());
  });

  it("each decision is announced", async () => {
    serveReview();
    await propose();

    await userEvent.click(within(card(1)).getByRole("button", { name: "Accept change 1" }));
    const live = await screen.findByText("Change 1 accepted.");
    expect(live).toHaveAttribute("aria-live", "polite");
    await userEvent.click(within(card(2)).getByRole("button", { name: "Reject change 2" }));
    expect(await screen.findByText("Change 2 rejected.")).toBe(live);
  });

  it("the top bar counts pending changes", async () => {
    serveReview();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Compose" }));
    expect(within(banner()).queryByRole("button", { name: "Accept all" })).not.toBeInTheDocument();
    await userEvent.type(promptBox(), "Tighten it");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await within(banner()).findByText("3 proposed changes")).toBeInTheDocument();
    // Before Edit and Compose.
    const acceptAll = within(banner()).getByRole("button", { name: "Accept all" });
    const rejectAll = within(banner()).getByRole("button", { name: "Reject all" });
    expect(follows(rejectAll, acceptAll)).toBe(true);
    expect(follows(acceptAll, within(banner()).getByRole("button", { name: "Edit" }))).toBe(true);

    await userEvent.click(within(card(1)).getByRole("button", { name: "Reject change 1" }));
    expect(await within(banner()).findByText("2 proposed changes")).toBeInTheDocument();
    await userEvent.click(within(card(2)).getByRole("button", { name: "Reject change 2" }));
    expect(await within(banner()).findByText("1 proposed change")).toBeInTheDocument();
    await userEvent.click(within(card(3)).getByRole("button", { name: "Reject change 3" }));
    await waitFor(() =>
      expect(within(banner()).queryByRole("button", { name: "Accept all" })).not.toBeInTheDocument(),
    );
    expect(within(banner()).queryByText(/proposed change/)).not.toBeInTheDocument();
  });

  it("summary rows jump to their card", async () => {
    serveReview();
    await propose();
    const panel = screen.getByRole("complementary", { name: "Compose" });

    await userEvent.click(within(panel).getByRole("button", { name: /^3\. Drop the widget/ }));

    expect(card(3)).toHaveFocus();
  });

  it("asks before closing with pending changes", async () => {
    serveReview();
    await propose();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(confirm).toHaveBeenCalledWith(
      "Close Compose? Changes you haven't accepted won't be shown again.",
    );
    expect(card(1)).toBeInTheDocument();

    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(screen.queryByRole("complementary", { name: "Compose" })).not.toBeInTheDocument();
    expect(queryCard(1)).not.toBeInTheDocument();
  });

  it("doesn't ask before closing once every change is decided", async () => {
    serveReview();
    await propose();
    await userEvent.click(within(banner()).getByRole("button", { name: "Reject all" }));
    await waitFor(() => expect(queryCard(3)).not.toBeInTheDocument());
    const confirm = vi.spyOn(window, "confirm");

    await userEvent.click(screen.getByRole("button", { name: "Close Compose" }));

    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("DocScreen, Ask", () => {
  function serveAsk() {
    serve();
    server.use(
      http.get("*/api/backend/workspaces/w2/stacks", () =>
        HttpResponse.json([{ id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 3 }]),
      ),
    );
  }

  const banner = () => screen.getByRole("banner");
  const askToggle = () => within(banner()).getByRole("button", { name: "Ask" });
  const askPanel = () => screen.queryByRole("complementary", { name: "Ask" });
  const question = () => screen.getByRole("textbox", { name: /question/ });

  async function openDoc() {
    serveAsk();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
  }

  /** Selects `text` inside the element that holds it, as a reader would. */
  function selectText(text: string) {
    const holder = screen.getByText(text, { exact: false });
    const node = holder.firstChild!;
    const at = (node.textContent ?? "").indexOf(text);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    act(() => {
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
  }

  afterEach(() => {
    document.getSelection()?.removeAllRanges();
  });

  it("Ask shows in read mode only", async () => {
    await openDoc();
    const toggle = askToggle();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("aria-controls", "ask-panel");
    // Wide screens only, like Compose: the 320px column needs the room.
    expect(toggle).toHaveClass("max-lg:hidden");
    // It sits before Edit, after Lens (DESIGN.md, Top bar).
    const buttons = within(banner()).getAllByRole("button");
    expect(buttons.indexOf(toggle)).toBeLessThan(
      buttons.indexOf(within(banner()).getByRole("button", { name: "Edit" })),
    );
    expect(askPanel()).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(banner()).queryByRole("button", { name: "Ask" })).not.toBeInTheDocument();
  });

  it("the Ask toggle opens a thread about the doc without a selection", async () => {
    await openDoc();
    await userEvent.click(askToggle());
    expect(askPanel()).toBeInTheDocument();
    expect(askToggle()).toHaveAttribute("aria-pressed", "true");
    expect(askToggle()).not.toHaveClass("max-lg:hidden");
    expect(within(askPanel()!).getByText("About this doc")).toBeInTheDocument();
    expect(question()).toHaveFocus();
  });

  it("the floating Ask opens a thread about the selection and focuses the field", async () => {
    const sent: unknown[] = [];
    server.use(
      http.post(`*/api/backend/docs/${DOC_ID}/ask/stream`, async ({ request }) => {
        sent.push(await request.json());
        return new HttpResponse(askEvents(), { headers: { "content-type": "text/event-stream" } });
      }),
    );
    await openDoc();
    expect(
      screen.queryByRole("button", { name: "Ask about the selected text" }),
    ).not.toBeInTheDocument();

    selectText("Pages map to");
    const floating = screen.getByRole("button", { name: "Ask about the selected text" });
    expect(floating).toHaveClass("max-lg:hidden");
    await userEvent.click(floating);

    expect(askPanel()).toBeInTheDocument();
    expect(within(askPanel()!).getByText("Pages map to")).toBeInTheDocument();
    expect(question()).toHaveFocus();
    await userEvent.type(question(), "Why?");
    await userEvent.click(within(askPanel()!).getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ quote: { block_id: "b1", text: "Pages map to" } });
  });

  it("the toggle asks about a selection made before it", async () => {
    await openDoc();
    selectText("A small cache.");
    await userEvent.click(askToggle());
    expect(within(askPanel()!).getByText("A small cache.")).toBeInTheDocument();
  });

  it("offers no floating Ask for a selection outside text blocks", async () => {
    await openDoc();
    selectText("This widget can't be shown yet.");
    expect(
      screen.queryByRole("button", { name: "Ask about the selected text" }),
    ).not.toBeInTheDocument();
  });

  it("Escape closes and returns focus to the toggle", async () => {
    await openDoc();
    await userEvent.click(askToggle());
    await userEvent.keyboard("{Escape}");
    expect(askPanel()).not.toBeInTheDocument();
    expect(askToggle()).toHaveFocus();

    await userEvent.click(askToggle());
    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));
    expect(askPanel()).not.toBeInTheDocument();
    expect(askToggle()).toHaveFocus();
  });

  it("Compose and Ask can't be open together", async () => {
    await openDoc();
    await userEvent.click(askToggle());
    expect(within(banner()).getByRole("button", { name: "Compose" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));

    await userEvent.click(within(banner()).getByRole("button", { name: "Compose" }));
    expect(askToggle()).toBeDisabled();
    selectText("Pages map to");
    expect(
      screen.queryByRole("button", { name: "Ask about the selected text" }),
    ).not.toBeInTheDocument();
  });

  it("Edit is disabled while a thread is open", async () => {
    await openDoc();
    await userEvent.click(askToggle());
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled();
  });

  it("closing discards the thread", async () => {
    server.use(
      http.post(
        `*/api/backend/docs/${DOC_ID}/ask/stream`,
        () => new HttpResponse(askEvents(), { headers: { "content-type": "text/event-stream" } }),
      ),
    );
    await openDoc();
    await userEvent.click(askToggle());
    await userEvent.type(question(), "What's a page?");
    await userEvent.click(within(askPanel()!).getByRole("button", { name: "Ask" }));
    expect(await screen.findByText(ASK_ANSWER.segments[0].text)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));
    await userEvent.click(askToggle());
    expect(screen.queryByText(ASK_ANSWER.segments[0].text)).not.toBeInTheDocument();
    expect(screen.queryByText("What's a page?")).not.toBeInTheDocument();
  });

  it("closing while it answers stops reading the stream", async () => {
    let aborted = false;
    server.use(
      http.post(`*/api/backend/docs/${DOC_ID}/ask/stream`, ({ request }) => {
        request.signal.addEventListener("abort", () => {
          aborted = true;
        });
        return new HttpResponse(new ReadableStream(), {
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );
    await openDoc();
    await userEvent.click(askToggle());
    await userEvent.type(question(), "What's a page?");
    await userEvent.click(within(askPanel()!).getByRole("button", { name: "Ask" }));
    await screen.findByText("Reading the doc and your sources…");
    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));
    await waitFor(() => expect(aborted).toBe(true));
  });

  it("blocks carry data-block-id without changing layout", async () => {
    await openDoc();
    const article = screen.getByRole("article");
    const wrappers = Array.from(article.querySelectorAll<HTMLElement>("[data-block-id]"));
    expect(wrappers.map((w) => [w.dataset.blockId, w.dataset.blockType])).toEqual([
      ["b1", "text"],
      ["b2", "image"],
      ["b3", "widget"],
      ["b4", "text"],
    ]);
    // display: contents keeps the article's flex gap between the blocks themselves.
    for (const wrapper of wrappers) expect(wrapper).toHaveClass("contents");
  });
});

describe("DocScreen, Lens", () => {
  const HASH_A = "a".repeat(64);
  const HASH_B = "b".repeat(64);
  const HASH_OLD = "0".repeat(64);

  const LENS_DOC: Doc = {
    ...DOC,
    blocks: [
      {
        id: "b1",
        type: "text",
        markdown: "Pages map to frames.",
        sources: [{ chunk_id: "k1", source_id: "s1", content_hash: HASH_A }],
      },
      {
        id: "b2",
        type: "text",
        markdown: "Swapping moves pages to disk.",
        sources: [{ chunk_id: "k9", source_id: "s2", content_hash: HASH_OLD }],
      },
      {
        id: "b3",
        type: "text",
        markdown: "The TLB caches translations.",
        sources: [{ chunk_id: "k5", source_id: "s3", content_hash: HASH_A }],
      },
      { id: "b4", type: "text", markdown: "Written by hand." },
    ],
  };

  function sourceJson(id: string, title: string, text: string, chunkId: string, hash: string) {
    return {
      id,
      workspace_id: "w2",
      kind: "text",
      title,
      text,
      chunk_count: 1,
      created_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:00:00Z",
      chunks: [{ id: chunkId, position: 0, start: 0, end: Array.from(text).length, content_hash: hash }],
    };
  }

  /** Serves the doc and its sources; returns the source ids fetched, in order. */
  function serveLens(doc: Doc = LENS_DOC) {
    const fetched: string[] = [];
    serve(doc);
    server.use(
      http.get("*/api/backend/stacks/:id", ({ params }) => {
        const id = String(params.id);
        fetched.push(id);
        switch (id) {
          case "s1":
            return HttpResponse.json(
              sourceJson("s1", "Lecture 7 slides", "Pages map to frames.", "k1", HASH_A),
            );
          case "s2":
            return HttpResponse.json(
              sourceJson("s2", "Textbook ch. 9", "Swapping writes pages out.", "k9", HASH_B),
            );
          default:
            return HttpResponse.json({ detail: "Source not found" }, { status: 404 });
        }
      }),
    );
    return fetched;
  }

  const banner = () => screen.getByRole("banner");
  const lensToggle = () => within(banner()).getByRole("button", { name: "Lens" });
  /** A block as Lens shows it: its marks and lines, or just the block when it isn't traced. */
  const blockOf = (id: string) => {
    const article = screen.getByRole("article");
    return (article.querySelector<HTMLElement>(`[data-lens-block="${id}"]`) ??
      article.querySelector<HTMLElement>(`[data-block-id="${id}"]`))!;
  };

  async function openLens(doc?: Doc) {
    const fetched = serveLens(doc);
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(lensToggle());
    return fetched;
  }

  it("Lens is a pressed toggle in read mode only, before Ask", async () => {
    serveLens();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });

    const toggle = lensToggle();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    // Every width: Lens needs no side column.
    expect(toggle).not.toHaveClass("max-lg:hidden");
    expect(toggle).not.toHaveClass("max-sm:hidden");
    const buttons = within(banner()).getAllByRole("button");
    expect(buttons.indexOf(toggle)).toBeLessThan(
      buttons.indexOf(within(banner()).getByRole("button", { name: "Ask" })),
    );

    await userEvent.click(toggle);
    expect(lensToggle()).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(lensToggle());
    expect(lensToggle()).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(banner()).queryByRole("button", { name: "Lens" })).not.toBeInTheDocument();
  });

  it("Lens fetches sources only when on", async () => {
    const fetched = serveLens();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    // Give any eager fetch the chance to happen.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(fetched).toEqual([]);

    await userEvent.click(lensToggle());
    await waitFor(() => expect([...fetched].sort()).toEqual(["s1", "s2", "s3"]));
  });

  it("grounded blocks show numbered sources that open the passage", async () => {
    await openLens();
    const block = blockOf("b1");
    const citation = await within(block).findByRole("button", {
      name: "Source 1: Lecture 7 slides",
    });
    expect(within(block).getByText("Sources")).toBeInTheDocument();
    // The trace mark: the block's text gets the dotted underline.
    expect(within(block).getByText("Pages map to frames.", { selector: "p" }).parentElement).toHaveClass(
      "decoration-dotted",
    );

    await userEvent.click(citation);
    expect(within(block).getByRole("link", { name: "Open in Stacks" })).toHaveAttribute(
      "href",
      "/stacks/s1?chunks=k1",
    );
    // A block that isn't traced gets nothing.
    expect(within(blockOf("b4")).queryByText("Sources")).not.toBeInTheDocument();
    expect(within(blockOf("b4")).getByText("Written by hand.").parentElement).not.toHaveClass(
      "decoration-dotted",
    );
  });

  it("a stale block says so and links to what changed", async () => {
    await openLens();
    const block = blockOf("b2");
    expect(
      await within(block).findByText("A source this came from has changed since it was written."),
    ).toBeInTheDocument();
    expect(within(block).getByRole("link", { name: "See what changed" })).toHaveAttribute(
      "href",
      "/stacks/s2?chunks=k9",
    );
    // Its only chunk changed, so nothing is left to cite.
    expect(within(block).queryByRole("button", { name: /^Source / })).not.toBeInTheDocument();
  });

  it("a removed source says so without a link", async () => {
    await openLens();
    const block = blockOf("b3");
    expect(
      await within(block).findByText("A source this came from was removed from Stacks."),
    ).toBeInTheDocument();
    expect(within(block).queryByRole("link")).not.toBeInTheDocument();
  });

  it("says when a source couldn't be checked", async () => {
    serve(LENS_DOC);
    server.use(
      http.get("*/api/backend/stacks/:id", () => HttpResponse.json({}, { status: 500 })),
    );
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(lensToggle());
    expect(
      await within(blockOf("b1")).findByText("Couldn't check this block's sources."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/has changed since/)).not.toBeInTheDocument();
  });

  it("nothing traced says so", async () => {
    const fetched = await openLens(DOC);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Nothing in this doc is traced to Stacks yet.",
    );
    expect(fetched).toEqual([]);
  });

  it("checking status", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    serve(LENS_DOC);
    server.use(
      http.get("*/api/backend/stacks/:id", async () => {
        await held;
        return HttpResponse.json({ detail: "Source not found" }, { status: 404 });
      }),
    );
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(lensToggle());

    expect(await screen.findByRole("status")).toHaveTextContent("Checking sources…");
    release();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(""));
    expect(screen.getAllByText("A source this came from was removed from Stacks.")).toHaveLength(3);
  });

  it("Lens's own lines aren't part of the block Ask quotes", async () => {
    await openLens();
    const staleLine = await screen.findByText(
      "A source this came from has changed since it was written.",
    );
    const sourcesLabel = await screen.findByText("Sources", { selector: "span" });
    const select = (range: Range) =>
      act(() => {
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
    const floatingAsk = () =>
      screen.queryByRole("button", { name: "Ask about the selected text" });

    // Inside the stale line: not the block's text, so not something to ask about.
    const inLine = document.createRange();
    inLine.selectNodeContents(staleLine);
    select(inLine);
    expect(floatingAsk()).not.toBeInTheDocument();

    // From the block's text into its Sources line: the quote wouldn't be in the doc.
    const text = screen.getByText("Pages map to frames.", { selector: "p" }).firstChild!;
    const across = document.createRange();
    across.setStart(text, 0);
    across.setEnd(sourcesLabel.firstChild!, "Sources".length);
    select(across);
    expect(floatingAsk()).not.toBeInTheDocument();

    // The block's own text still works.
    const inside = document.createRange();
    inside.setStart(text, 0);
    inside.setEnd(text, "Pages map to".length);
    select(inside);
    expect(floatingAsk()).toBeInTheDocument();
    document.getSelection()?.removeAllRanges();
  });

  it("Lens off renders exactly as before", async () => {
    serveLens();
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    const article = screen.getByRole("article");
    const before = article.innerHTML;
    expect(screen.queryByText("Sources")).not.toBeInTheDocument();

    await userEvent.click(lensToggle());
    await within(blockOf("b1")).findByRole("button", { name: "Source 1: Lecture 7 slides" });
    await userEvent.click(lensToggle());
    expect(screen.getByRole("article").innerHTML).toBe(before);
  });

  it("saving an edit keeps sources", async () => {
    const bodies: Patch[] = [];
    serveLens();
    server.use(
      http.patch(`*/api/backend/docs/${DOC_ID}`, async ({ request }) => {
        const body = (await request.json()) as Patch;
        bodies.push(body);
        return HttpResponse.json({ ...LENS_DOC, blocks: body.blocks, revision: 4 });
      }),
    );
    renderDoc();
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.clear(firstBlock());
    await userEvent.type(firstBlock(), "Pages map to page frames.");
    await userEvent.click(saveButton());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].blocks).toEqual([
      { ...LENS_DOC.blocks[0], markdown: "Pages map to page frames." },
      LENS_DOC.blocks[1],
      LENS_DOC.blocks[2],
      LENS_DOC.blocks[3],
    ]);
  });
});
