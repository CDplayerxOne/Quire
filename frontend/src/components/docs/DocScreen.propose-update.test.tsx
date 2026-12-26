import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProposedChange } from "@/components/compose/compose-api";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { DocScreen } from "./DocScreen";
import type { Doc } from "./docs-api";

/*
 * Lens's Propose update (DESIGN.md, Lens marks): a stale block opens Compose
 * with its changed sources picked and a prompt to update it. The serve and
 * renderDoc helpers follow DocScreen.test.tsx.
 */

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(),
  usePathname: () => "/docs/d1",
}));

beforeEach(() => {
  vi.mocked(useRouter).mockReturnValue({ push: vi.fn(), replace: vi.fn() } as unknown as ReturnType<
    typeof useRouter
  >);
});

const DOC_ID = "d1";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_OLD = "0".repeat(64);

const DOC: Doc = {
  id: DOC_ID,
  workspace_id: "w2",
  title: "Virtual memory",
  revision: 3,
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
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
  ],
};

const UPDATE_B2 =
  "Update the block that starts “Swapping moves pages to disk.” so it matches “Textbook ch. 9” as it is now.";
const UPDATE_B3 =
  "The block that starts “The TLB caches translations.” came from a source that was removed from Stacks. Update it from what's still in Stacks, or remove it.";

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

/** The edit Compose proposes for b2, grounded in s2 as it is now. */
const EDIT_B2 = {
  id: "pc1",
  session_id: "cs1",
  doc_id: DOC_ID,
  position: 0,
  kind: "edit_text",
  change: {
    kind: "edit_text",
    anchor: {
      block_id: "b2",
      start: 9,
      end: 29,
      quote: "moves pages to disk.",
      prefix: "Swapping ",
      suffix: "",
    },
    markdown: "writes pages out.",
    sources: [{ chunk_id: "k9", source_id: "s2", content_hash: HASH_B }],
  },
  summary: "Match the textbook",
  prompt: UPDATE_B2,
  status: "proposed",
  base_revision: 3,
  created_at: "2026-12-26T10:00:00Z",
  decided_at: null,
} as ProposedChange;

type Sent = { prompt: string; source_ids: string[]; session_id?: string | null };

/**
 * Serves the doc, Stacks, the sources Lens reads, Compose's stream (which
 * proposes EDIT_B2 unless `stream` answers) and accept, applying the edit the
 * way the server does once outdated chunks are dropped (#60).
 */
function serve(options: { stream?: () => Response } = {}) {
  let current: Doc = DOC;
  const sent: Sent[] = [];
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ id: 2, public_id: "w2", user_id: 9, name: "Operating systems" }]),
    ),
    http.get(`*/api/backend/docs/${DOC_ID}`, () => HttpResponse.json(current)),
    http.get("*/api/backend/workspaces/w2/stacks", () =>
      HttpResponse.json([
        { id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 1 },
        { id: "s2", title: "Textbook ch. 9", kind: "text", chunk_count: 1 },
      ]),
    ),
    http.get("*/api/backend/stacks/:id", ({ params }) => {
      switch (String(params.id)) {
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
    http.post(`*/api/backend/docs/${DOC_ID}/compose/stream`, async ({ request }) => {
      sent.push((await request.json()) as Sent);
      if (options.stream) return options.stream();
      const body = `event: done\ndata: ${JSON.stringify({
        session: { id: "cs1", doc_id: DOC_ID, created_at: "", updated_at: "" },
        message: "I've proposed one change.",
        changes: [EDIT_B2],
      })}\n\n`;
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
    http.post("*/api/backend/compose/changes/:id/accept", () => {
      current = {
        ...current,
        revision: current.revision + 1,
        blocks: current.blocks.map((b) =>
          b.id === "b2" && b.type === "text"
            ? {
                ...b,
                markdown: "Swapping writes pages out.",
                sources: [{ chunk_id: "k9", source_id: "s2", content_hash: HASH_B }],
              }
            : b,
        ),
      };
      return HttpResponse.json({ doc: current, change: { ...EDIT_B2, status: "accepted" } });
    }),
  );
  return sent;
}

const banner = () => screen.getByRole("banner");
const composePanel = () => screen.queryByRole("complementary", { name: "Compose" });
const promptBox = () => screen.getByRole("textbox", { name: "Message Compose" });
const blockOf = (id: string) =>
  screen.getByRole("article").querySelector<HTMLElement>(`[data-lens-block="${id}"]`)!;
const proposeIn = (id: string) => within(blockOf(id)).getByRole("button", { name: "Propose update" });
const picked = (title: RegExp) =>
  within(screen.getByRole("group", { name: "Sources" })).getByRole("button", { name: title });

async function openLens() {
  renderWithQuery(<DocScreen docId={DOC_ID} accountName="Sam Lee" startEditing={false} />);
  await screen.findByRole("heading", { level: 1 });
  await userEvent.click(within(banner()).getByRole("button", { name: "Lens" }));
  await within(blockOf("b2")).findByText(
    "A source this came from has changed since it was written.",
  );
  await within(blockOf("b3")).findByText("A source this came from was removed from Stacks.");
}

describe("DocScreen, Propose update from Lens", () => {
  it("a stale block offers Propose update, wide screens only", async () => {
    serve();
    await openLens();
    const button = proposeIn("b2");
    expect(button).toHaveClass("max-lg:hidden");
    expect(button).toHaveAccessibleDescription(
      "A source this came from has changed since it was written.",
    );
    // After See what changed.
    const link = within(blockOf("b2")).getByRole("link", { name: "See what changed" });
    expect(link.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A removed source has nothing to open, but can still be updated.
    expect(proposeIn("b3")).toHaveAccessibleDescription(
      "A source this came from was removed from Stacks.",
    );
  });

  it("a current block offers none", async () => {
    serve();
    await openLens();
    await within(blockOf("b1")).findByRole("button", { name: "Source 1: Lecture 7 slides" });
    expect(
      within(blockOf("b1")).queryByRole("button", { name: "Propose update" }),
    ).not.toBeInTheDocument();
  });

  it("opens Compose with the changed source picked and the prompt filled and focused", async () => {
    const sent = serve();
    await openLens();
    await userEvent.click(proposeIn("b2"));

    expect(composePanel()).toBeInTheDocument();
    expect(promptBox()).toHaveValue(UPDATE_B2);
    expect(promptBox()).toHaveFocus();
    expect(await screen.findByText("Stacks: 1 source")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Textbook ch\. 9/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(picked(/Lecture 7 slides/)).toHaveAttribute("aria-pressed", "false");

    // It can be edited before it's sent.
    await userEvent.type(promptBox(), " Keep it short.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      prompt: `${UPDATE_B2} Keep it short.`,
      source_ids: ["s2"],
      session_id: null,
    });
  });

  it("a removed source opens Compose with nothing picked", async () => {
    serve();
    await openLens();
    await userEvent.click(proposeIn("b3"));
    expect(promptBox()).toHaveValue(UPDATE_B3);
    expect(screen.getByText("Stacks: no sources")).toBeInTheDocument();
  });

  it("pressing it while Compose is open replaces prompt and picks and keeps pending cards", async () => {
    const sent = serve();
    await openLens();
    await userEvent.click(proposeIn("b2"));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("I've proposed one change.")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /^Change 1: / })).toBeInTheDocument();

    await userEvent.type(promptBox(), "Something unsent");
    await userEvent.click(picked(/Lecture 7 slides/));
    await userEvent.click(proposeIn("b3"));

    expect(promptBox()).toHaveValue(UPDATE_B3);
    expect(promptBox()).toHaveFocus();
    expect(screen.getByText("Stacks: no sources")).toBeInTheDocument();
    // The session and its pending change stay.
    expect(screen.getByText("I've proposed one change.")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /^Change 1: / })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ prompt: UPDATE_B3, source_ids: [], session_id: "cs1" });
  });

  it("is disabled while Ask is open", async () => {
    serve();
    await openLens();
    await userEvent.click(within(banner()).getByRole("button", { name: "Ask" }));
    expect(proposeIn("b2")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));
    expect(proposeIn("b2")).toBeEnabled();
  });

  it("is disabled while Compose is working", async () => {
    let finish = () => {};
    const encoder = new TextEncoder();
    serve({
      stream: () =>
        new HttpResponse(
          new ReadableStream<Uint8Array>({
            start(controller) {
              finish = () => {
                controller.enqueue(
                  encoder.encode(
                    `event: done\ndata: ${JSON.stringify({
                      session: { id: "cs1", doc_id: DOC_ID, created_at: "", updated_at: "" },
                      message: "Nothing to change.",
                      changes: [],
                    })}\n\n`,
                  ),
                );
                controller.close();
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    await openLens();
    await userEvent.click(proposeIn("b2"));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Reading the doc and your sources…");
    expect(proposeIn("b2")).toBeDisabled();
    expect(proposeIn("b3")).toBeDisabled();

    act(() => finish());
    expect(await screen.findByText("Nothing to change.")).toBeInTheDocument();
    expect(proposeIn("b2")).toBeEnabled();
  });

  it("closing Compose and reopening from the toggle starts blank", async () => {
    serve();
    await openLens();
    await userEvent.click(proposeIn("b2"));
    expect(promptBox()).toHaveValue(UPDATE_B2);

    await userEvent.keyboard("{Escape}");
    expect(composePanel()).not.toBeInTheDocument();
    const toggle = within(banner()).getByRole("button", { name: "Compose" });
    expect(toggle).toHaveFocus();

    await userEvent.click(toggle);
    expect(promptBox()).toHaveValue("");
    expect(screen.getByText("Stacks: no sources")).toBeInTheDocument();
  });

  it("once the accepted edit drops the outdated chunk the block is no longer marked stale", async () => {
    serve();
    await openLens();
    await userEvent.click(proposeIn("b2"));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("I've proposed one change.");
    const card = screen.getByRole("group", { name: /^Change 1: / });
    await userEvent.click(within(card).getByRole("button", { name: /^Accept/ }));

    await waitFor(() =>
      expect(blockOf("b2").querySelector('[data-block-id="b2"]')).toHaveTextContent(
        "Swapping writes pages out.",
      ),
    );
    expect(
      within(blockOf("b2")).queryByText(
        "A source this came from has changed since it was written.",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(blockOf("b2")).queryByRole("button", { name: "Propose update" }),
    ).not.toBeInTheDocument();
    expect(
      within(blockOf("b2")).getByRole("button", { name: "Source 1: Textbook ch. 9" }),
    ).toBeInTheDocument();
  });
});
