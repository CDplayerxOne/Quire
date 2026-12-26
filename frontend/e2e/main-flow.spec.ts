import { expect, test, type Page } from "@playwright/test";

// The main flow end to end on the dev-only preview routes, with the API mocked
// at the same-origin proxy: a source in Stacks, a Compose change grounded in
// it, an Ask answer about that change, the answer promoted into the doc, and
// Lens tracing it back to the source (SPEC §3; DESIGN.md: Compose panel,
// Diffs, Thread card (Ask), Lens marks). Compose and Ask are wide-screen only.

const DOC_ID = "00000000-0000-4000-8000-000000000001";
const HASH_A = "a".repeat(64);
const SOURCE_TITLE = "Lecture 7 slides";
// Unlike the answer's words, so a search for the answer never finds this excerpt.
const SOURCE_TEXT = "Every page and every frame hold 4 KB, so offsets within a page stay put.";
const COMPOSED = "Pages map to frames of the same size.";
const QUESTION = "Why the same size?";
const PROMOTED = "> **Why the same size?**\n>\n> So an offset carries over.";
const ANSWER_TEXT = "So an offset carries over.";

type BlockSource = { chunk_id: string; source_id: string; content_hash: string };
type Block = { id: string; type: "text"; markdown: string; sources?: BlockSource[] };
type Doc = {
  id: string;
  workspace_id: string;
  title: string;
  revision: number;
  created_at: string;
  updated_at: string;
  blocks: Block[];
};

const DOC: Doc = {
  id: DOC_ID,
  workspace_id: "w1",
  title: "Preview doc",
  revision: 3,
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  blocks: [{ id: "b1", type: "text", markdown: "# Paging\n\nVirtual memory is split into pages." }],
};

const SOURCE = {
  id: "s1",
  workspace_id: "w1",
  kind: "text",
  title: SOURCE_TITLE,
  text: SOURCE_TEXT,
  chunk_count: 1,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  index_status: "indexed",
  index_error: null,
  indexed_at: "2026-12-20T10:01:00Z",
  chunks: [{ id: "k1", position: 0, start: 0, end: SOURCE_TEXT.length, content_hash: HASH_A }],
};

const K1: BlockSource = { chunk_id: "k1", source_id: "s1", content_hash: HASH_A };

function session(id: string) {
  return {
    id,
    doc_id: DOC_ID,
    created_at: "2026-12-26T10:00:00Z",
    updated_at: "2026-12-26T10:00:00Z",
  };
}

function insert(options: {
  id: string;
  sessionId: string;
  summary: string;
  prompt: string;
  afterBlockId: string;
  block: Block;
  baseRevision: number;
}) {
  return {
    id: options.id,
    session_id: options.sessionId,
    doc_id: DOC_ID,
    position: 0,
    kind: "insert_block",
    change: { kind: "insert_block", after_block_id: options.afterBlockId, block: options.block },
    summary: options.summary,
    prompt: options.prompt,
    status: "proposed",
    base_revision: options.baseRevision,
    created_at: "2026-12-26T10:00:00Z",
    decided_at: null,
  };
}

const COMPOSE_CHANGE = insert({
  id: "pc1",
  sessionId: "cs1",
  summary: "Frames added",
  prompt: "Say how pages map to frames",
  afterBlockId: "b1",
  block: { id: "nb1", type: "text", markdown: COMPOSED, sources: [K1] },
  baseRevision: 3,
});

const PROMOTE_CHANGE = insert({
  id: "pp1",
  sessionId: "cs2",
  summary: "Promoted from Ask",
  prompt: QUESTION,
  afterBlockId: "nb1",
  block: { id: "pb1", type: "text", markdown: PROMOTED, sources: [K1] },
  baseRevision: 4,
});

const ANSWER = {
  segments: [{ text: ANSWER_TEXT, citations: [0] }],
  citations: [
    {
      source_id: "s1",
      source_title: SOURCE_TITLE,
      chunk_ids: ["k1"],
      start: 0,
      end: SOURCE_TEXT.length,
      excerpt: SOURCE_TEXT,
    },
  ],
  model: "claude-opus-5-6",
};

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const STREAM_HEADERS = { "content-type": "text/event-stream", "cache-control": "no-store" };

/** Serves Stacks, the doc and every AI route, applying accepted inserts as the server would. */
async function mockApi(page: Page) {
  let current = DOC;
  const changes = new Map([
    [COMPOSE_CHANGE.id, COMPOSE_CHANGE],
    [PROMOTE_CHANGE.id, PROMOTE_CHANGE],
  ]);
  const log = {
    composed: [] as unknown[],
    asked: [] as unknown[],
    promoted: [] as unknown[],
    accepted: [] as { id: string; body: unknown }[],
  };

  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route("**/api/backend/workspaces/w1/stacks", (route) =>
    route.fulfill({ json: [{ id: "s1", title: SOURCE_TITLE, kind: "text", chunk_count: 1 }] }),
  );
  await page.route("**/api/backend/stacks/s1", (route) => route.fulfill({ json: SOURCE }));
  await page.route(`**/api/backend/docs/${DOC_ID}`, (route) => route.fulfill({ json: current }));
  await page.route(`**/api/backend/docs/${DOC_ID}/compose/stream`, (route) => {
    log.composed.push(route.request().postDataJSON());
    return route.fulfill({
      headers: STREAM_HEADERS,
      body:
        sse("progress", { step: "reading" }) +
        sse("progress", { step: "writing", changes: 1 }) +
        sse("done", {
          session: session("cs1"),
          message: "I've proposed one change. Nothing changes until you accept it.",
          changes: [COMPOSE_CHANGE],
        }),
    });
  });
  await page.route(`**/api/backend/docs/${DOC_ID}/ask/stream`, (route) => {
    log.asked.push(route.request().postDataJSON());
    return route.fulfill({
      headers: STREAM_HEADERS,
      body:
        sse("progress", { step: "reading" }) +
        sse("progress", { step: "writing" }) +
        sse("text", { text: ANSWER_TEXT }) +
        sse("done", ANSWER),
    });
  });
  await page.route(`**/api/backend/docs/${DOC_ID}/ask/promote`, (route) => {
    log.promoted.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: {
        session: session("cs2"),
        message: "Promoted from Ask. Accept or reject it in the doc.",
        changes: [PROMOTE_CHANGE],
      },
    });
  });
  await page.route("**/api/backend/compose/changes/*/accept", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    log.accepted.push({ id, body: route.request().postDataJSON() });
    const change = changes.get(id)!;
    const { after_block_id, block } = change.change;
    const at = current.blocks.findIndex((b) => b.id === after_block_id) + 1;
    current = {
      ...current,
      blocks: [...current.blocks.slice(0, at), block, ...current.blocks.slice(at)],
      revision: current.revision + 1,
    };
    return route.fulfill({ json: { doc: current, change: { ...change, status: "accepted" } } });
  });
  return log;
}

/** Selects `text` inside the paragraph that holds it, as a reader dragging would. */
async function selectInParagraph(page: Page, text: string) {
  await page.evaluate((wanted) => {
    const walker = document.createTreeWalker(document.querySelector("article")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`No text node holds ${wanted}`);
  }, text);
}

const card = (page: Page, n: number) =>
  page.getByRole("group", { name: new RegExp(`^Change ${n}: `) });

test.describe("Main flow", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Compose and Ask are wide-screen only");
  });

  test("a source in Stacks grounds a Compose change, an Ask answer is promoted, Lens traces both", async ({
    page,
  }) => {
    const log = await mockApi(page);

    await test.step("Stacks: the source is listed and indexed", async () => {
      await page.goto("/dev/stacks");
      await expect(page.getByRole("table", { name: "Sources in Preview workspace" })).toBeVisible();
      await expect(page.getByRole("row", { name: `${SOURCE_TITLE} Text 1` })).toBeVisible();

      await page.goto("/dev/stacks/source");
      await expect(page.getByRole("heading", { level: 1, name: SOURCE_TITLE })).toBeVisible();
      await expect(page.getByRole("status")).toHaveText("Indexed");
    });

    await test.step("Compose: propose from the source and accept", async () => {
      await page.goto("/dev/doc");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");

      await page.getByRole("banner").getByRole("button", { name: "Compose", exact: true }).click();
      const panel = page.getByRole("complementary", { name: "Compose" });
      await expect(panel).toBeVisible();
      const chip = panel.getByRole("group", { name: "Sources" }).getByRole("button", {
        name: new RegExp(SOURCE_TITLE),
      });
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true");

      await panel.getByRole("textbox", { name: "Message Compose" }).fill("Say how pages map to frames");
      await panel.getByRole("button", { name: "Send" }).click();

      await expect(card(page, 1)).toHaveAccessibleName("Change 1: new text block");
      await expect(card(page, 1)).toContainText(COMPOSED);
      expect(log.composed).toHaveLength(1);
      expect(log.composed[0]).toMatchObject({
        prompt: "Say how pages map to frames",
        source_ids: ["s1"],
        session_id: null,
      });

      await card(page, 1).getByRole("button", { name: "Accept change 1" }).click();
      await expect(card(page, 1)).toHaveCount(0);
      await expect(page.getByRole("article").getByText(COMPOSED)).toBeVisible();
      expect(log.accepted).toEqual([{ id: "pc1", body: { revision: 3 } }]);

      // Nothing is left to review, so closing asks nothing.
      await panel.getByRole("button", { name: "Close Compose" }).click();
      await expect(panel).toBeHidden();
    });

    await test.step("Ask: a cited answer about the new paragraph", async () => {
      await selectInParagraph(page, "Pages map to frames");
      await page.getByRole("button", { name: "Ask about the selected text" }).click();

      const panel = page.getByRole("complementary", { name: "Ask" });
      await expect(panel).toBeVisible();
      const question = panel.getByRole("textbox", { name: "Ask a question" });
      await expect(question).toBeFocused();
      await question.fill(QUESTION);
      await panel.getByRole("button", { name: "Ask", exact: true }).click();

      await expect(panel.getByText(ANSWER_TEXT)).toBeVisible();
      await expect(panel.getByRole("button", { name: `Source 1: ${SOURCE_TITLE}` })).toBeVisible();
      expect(log.asked).toHaveLength(1);
      expect(log.asked[0]).toMatchObject({
        question: QUESTION,
        quote: { block_id: "nb1", text: "Pages map to frames" },
      });
    });

    await test.step("Promote: the answer becomes a change, accepted into the doc", async () => {
      const ask = page.getByRole("complementary", { name: "Ask" });
      const promote = ask.getByRole("button", { name: "Promote answer 1" });
      await expect(promote).toBeEnabled();
      await promote.focus();
      await page.keyboard.press("Enter");

      await expect(ask).toBeHidden();
      await expect(page.getByRole("complementary", { name: "Compose" })).toBeVisible();
      await expect(card(page, 1)).toBeFocused();
      await expect(card(page, 1)).toHaveAccessibleName("Change 1: new text block");
      await expect(card(page, 1).getByText(QUESTION)).toBeVisible();
      expect(log.promoted).toEqual([
        {
          question: QUESTION,
          answer: ANSWER_TEXT,
          citations: [{ source_id: "s1", chunk_ids: ["k1"] }],
          after_block_id: "nb1",
          model: "claude-opus-5-6",
        },
      ]);

      await card(page, 1).getByRole("button", { name: "Accept change 1" }).click();
      await expect(card(page, 1)).toHaveCount(0);
      const quote = page.getByRole("article").locator("blockquote");
      await expect(quote.locator("strong")).toHaveText(QUESTION);
      await expect(quote).toContainText(ANSWER_TEXT);
      expect(log.accepted).toEqual([
        { id: "pc1", body: { revision: 3 } },
        { id: "pp1", body: { revision: 4 } },
      ]);
    });

    await test.step("Lens: the promoted block traces back to the source", async () => {
      const compose = page.getByRole("complementary", { name: "Compose" });
      await compose.getByRole("button", { name: "Close Compose" }).click();
      await expect(compose).toBeHidden();

      const lens = page.getByRole("banner").getByRole("button", { name: "Lens", exact: true });
      await lens.click();
      await expect(lens).toHaveAttribute("aria-pressed", "true");

      const promoted = page.locator('[data-lens-block="pb1"]');
      await expect(
        promoted.getByRole("button", { name: `Source 1: ${SOURCE_TITLE}` }),
      ).toBeVisible();
      await expect(page.locator('[data-lens-block="nb1"]')).toBeVisible();
      await expect(page.getByRole("article")).not.toContainText("has changed");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    });
  });
});
