import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComposeResult, ProposedChange } from "@/components/compose/compose-api";
import { ASK_ANSWER_5_6, askEvents, promoteResult } from "@/test/ask-fixtures";
import { composeEvents } from "@/test/compose-fixtures";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { DocScreen } from "./DocScreen";
import type { Doc } from "./docs-api";

/*
 * Promote: an Ask answer becomes a change in Compose's review cards
 * (DESIGN.md, Thread card (Ask)). Kept apart from DocScreen.test.tsx, which
 * every stacked PR edits.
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

afterEach(() => {
  document.getSelection()?.removeAllRanges();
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
    { id: "b4", type: "text", markdown: "## The TLB\n\nA small cache." },
  ],
};

const QUESTION = "Why the same size?";
const PROMOTED = promoteResult({
  question: QUESTION,
  afterBlockId: "b1",
  markdown: "> **Why the same size?**\n>\n> So an offset carries over.",
});
const GONE =
  "The text this answer was about isn't in this doc any more. Reload the doc, then ask again.";

type Promoted = { status: number; body: ComposeResult | { detail: string } } | "hold";

/**
 * Serves the doc, Stacks, Ask's stream, Promote, Compose's stream and the
 * decision routes, applying accepted inserts as the server would. Records
 * every body sent.
 */
function serveAll(options: { promote?: () => Promoted } = {}) {
  const { promote = () => ({ status: 201, body: PROMOTED }) } = options;
  let current: Doc = DOC;
  const log = {
    promoted: [] as unknown[],
    composed: [] as unknown[],
    accepted: [] as { id: string; revision: number }[],
    rejected: [] as string[],
    docReads: 0,
    promoteAborted: false,
  };
  const changes = new Map<string, ProposedChange>(PROMOTED.changes.map((c) => [c.id, c]));
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ id: 2, public_id: "w2", user_id: 9, name: "Operating systems" }]),
    ),
    http.get(`*/api/backend/docs/${DOC_ID}`, () => {
      log.docReads += 1;
      return HttpResponse.json(current);
    }),
    http.get("*/api/backend/workspaces/w2/stacks", () =>
      HttpResponse.json([{ id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 3 }]),
    ),
    http.post(
      `*/api/backend/docs/${DOC_ID}/ask/stream`,
      () =>
        new HttpResponse(askEvents(ASK_ANSWER_5_6), {
          headers: { "content-type": "text/event-stream" },
        }),
    ),
    http.post(`*/api/backend/docs/${DOC_ID}/ask/promote`, async ({ request }) => {
      log.promoted.push(await request.json());
      const answer = promote();
      if (answer === "hold") {
        request.signal.addEventListener("abort", () => (log.promoteAborted = true));
        return new Promise<Response>(() => {});
      }
      return HttpResponse.json(answer.body, { status: answer.status });
    }),
    http.post(`*/api/backend/docs/${DOC_ID}/compose/stream`, async ({ request }) => {
      log.composed.push(await request.json());
      const next: ComposeResult = {
        session: PROMOTED.session,
        message: "I've shortened it.",
        changes: [
          {
            ...PROMOTED.changes[0],
            id: "pp2",
            position: 1,
            summary: "Shorter",
            prompt: "Shorter",
          },
        ],
      };
      changes.set("pp2", next.changes[0]);
      return new HttpResponse(composeEvents(next), {
        headers: { "content-type": "text/event-stream" },
      });
    }),
    http.post("*/api/backend/compose/changes/:id/accept", async ({ request, params }) => {
      const id = String(params.id);
      const { revision } = (await request.json()) as { revision: number };
      log.accepted.push({ id, revision });
      const change = changes.get(id)!;
      if (change.change.kind === "insert_block") {
        const { after_block_id, block } = change.change;
        const at = current.blocks.findIndex((b) => b.id === after_block_id) + 1;
        current = {
          ...current,
          blocks: [...current.blocks.slice(0, at), block, ...current.blocks.slice(at)],
          revision: current.revision + 1,
        };
      }
      return HttpResponse.json({ doc: current, change: { ...change, status: "accepted" } });
    }),
    http.post("*/api/backend/compose/changes/:id/reject", ({ params }) => {
      const id = String(params.id);
      log.rejected.push(id);
      return HttpResponse.json({ ...changes.get(id)!, status: "rejected" });
    }),
  );
  return log;
}

const banner = () => screen.getByRole("banner");
const askPanel = () => screen.queryByRole("complementary", { name: "Ask" });
const composePanel = () => screen.queryByRole("complementary", { name: "Compose" });
const card = () => screen.getByRole("group", { name: /^Change 1: / });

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

/** Opens the doc, asks about "Pages map to" and waits for the answer. */
async function askAboutSelection(options: { strict?: boolean } = {}) {
  const screenUi = <DocScreen docId={DOC_ID} accountName="Sam Lee" />;
  renderWithQuery(options.strict ? <StrictMode>{screenUi}</StrictMode> : screenUi);
  await screen.findByRole("heading", { level: 1 });
  selectText("Pages map to");
  await userEvent.click(screen.getByRole("button", { name: "Ask about the selected text" }));
  await userEvent.type(screen.getByRole("textbox", { name: /question/ }), QUESTION);
  await userEvent.click(within(askPanel()!).getByRole("button", { name: "Ask" }));
  return screen.findByRole("button", { name: "Promote answer 1" });
}

describe("DocScreen, Promote", () => {
  it("sends the question, answer, citations, quoted block and model", async () => {
    const log = serveAll();
    await userEvent.click(await askAboutSelection());

    await waitFor(() => expect(log.promoted).toHaveLength(1));
    expect(log.promoted[0]).toEqual({
      question: QUESTION,
      answer:
        "A page is a fixed-size block of virtual memory. The TLB caches recent translations." +
        " That's all the sources say.",
      citations: [
        { source_id: "s1", chunk_ids: ["c1", "c2"] },
        { source_id: "s2", chunk_ids: ["c9"] },
      ],
      after_block_id: "b1",
      model: "claude-opus-5-6",
    });
  });

  it("closes Ask, opens Compose and focuses the promoted change's card", async () => {
    serveAll();
    const promote = await askAboutSelection();
    promote.focus();
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(composePanel()).toBeInTheDocument());
    expect(askPanel()).not.toBeInTheDocument();
    expect(within(banner()).getByRole("button", { name: "Compose" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() => expect(card()).toHaveFocus());
    expect(card()).toHaveAccessibleName("Change 1: new text block");
    expect(within(card()).getByText("Why the same size?")).toBeInTheDocument();
    // Accept and Reject come next from the keyboard.
    await userEvent.tab();
    expect(within(card()).getByRole("button", { name: "Reject change 1" })).toHaveFocus();
    await userEvent.tab();
    expect(within(card()).getByRole("button", { name: "Accept change 1" })).toHaveFocus();
    // Nothing changed in the doc until it's accepted.
    expect(within(banner()).getByText("1 proposed change")).toBeInTheDocument();
  });

  it("focuses the promoted change's card under StrictMode too, as in development", async () => {
    // StrictMode runs mount effects twice, so Compose focuses its prompt again
    // after the doc screen first moved focus to the card.
    serveAll();
    await userEvent.click(await askAboutSelection({ strict: true }));

    await waitFor(() => expect(composePanel()).toBeInTheDocument());
    await waitFor(() => expect(card()).toHaveFocus());
  });

  it("the Compose panel shows the question and the server's note, and it's announced", async () => {
    serveAll();
    await userEvent.click(await askAboutSelection());

    const panel = await waitFor(() => composePanel()!);
    expect(within(panel).getByText(QUESTION)).toBeInTheDocument();
    expect(
      within(panel).getByText("Promoted from Ask. Accept or reject it in the doc."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText("Answer promoted. Accept or reject change 1 in the doc."),
      ).toBeInTheDocument(),
    );
  });

  it("the promoted change is accepted like any other", async () => {
    const log = serveAll();
    await userEvent.click(await askAboutSelection());
    await waitFor(() => expect(card()).toBeInTheDocument());

    await userEvent.click(within(card()).getByRole("button", { name: "Accept change 1" }));

    await waitFor(() => expect(log.accepted).toEqual([{ id: "pp1", revision: 3 }]));
    const article = screen.getByRole("article");
    const quote = await within(article).findByText("So an offset carries over.");
    expect(quote.closest("blockquote")).not.toBeNull();
    expect(within(article).getByText("Why the same size?").tagName).toBe("STRONG");
    expect(screen.queryByRole("group", { name: /^Change 1: / })).not.toBeInTheDocument();
  });

  it("Reject removes the card and leaves the doc", async () => {
    const log = serveAll();
    await userEvent.click(await askAboutSelection());
    await waitFor(() => expect(card()).toBeInTheDocument());

    await userEvent.click(within(card()).getByRole("button", { name: "Reject change 1" }));

    await waitFor(() => expect(log.rejected).toEqual(["pp1"]));
    expect(screen.queryByRole("group", { name: /^Change 1: / })).not.toBeInTheDocument();
    expect(screen.queryByText("So an offset carries over.")).not.toBeInTheDocument();
    expect(log.accepted).toEqual([]);
  });

  it("a follow-up Compose prompt adds to the promoted session", async () => {
    const log = serveAll();
    await userEvent.click(await askAboutSelection());
    await waitFor(() => expect(card()).toBeInTheDocument());

    await userEvent.type(screen.getByRole("textbox", { name: "Message Compose" }), "Shorter");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await screen.findByText("I've shortened it.");
    expect(log.composed).toEqual([{ prompt: "Shorter", source_ids: [], session_id: "cs9" }]);
    expect(screen.getByRole("group", { name: /^Change 2: / })).toBeInTheDocument();
  });

  it("a 409 keeps Ask open with Reload doc, which reloads and closes the thread", async () => {
    const log = serveAll({ promote: () => ({ status: 409, body: { detail: GONE } }) });
    await userEvent.click(await askAboutSelection());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(GONE);
    expect(askPanel()).toBeInTheDocument();
    expect(composePanel()).not.toBeInTheDocument();
    const reads = log.docReads;

    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));

    await waitFor(() => expect(askPanel()).not.toBeInTheDocument());
    expect(log.docReads).toBe(reads + 1);
    expect(composePanel()).not.toBeInTheDocument();
  });

  it("closing Ask while Promote is sent opens nothing", async () => {
    const log = serveAll({ promote: () => "hold" });
    await userEvent.click(await askAboutSelection());
    await screen.findByRole("button", { name: "Promoting… answer 1" });

    await userEvent.click(screen.getByRole("button", { name: "Close Ask" }));

    await waitFor(() => expect(log.promoteAborted).toBe(true));
    expect(askPanel()).not.toBeInTheDocument();
    expect(composePanel()).not.toBeInTheDocument();
    // A new thread starts with nothing pending.
    await userEvent.click(within(banner()).getByRole("button", { name: "Ask" }));
    expect(screen.queryByRole("button", { name: /Promoting/ })).not.toBeInTheDocument();
  });

  it("Promote is off while a new doc is being created", async () => {
    serveAll();
    server.use(http.post("*/api/backend/workspaces/w2/docs", () => new Promise<Response>(() => {})));
    const promote = await askAboutSelection();

    await userEvent.click(screen.getByRole("button", { name: "New doc" }));

    await waitFor(() => expect(promote).toBeDisabled());
  });
});
