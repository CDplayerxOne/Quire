import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LEAVE_MESSAGE } from "@/components/shell/leave-guard";
import { createLinkRouter } from "@/test/link-router";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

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
