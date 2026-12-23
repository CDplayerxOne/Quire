import { expect, test, type Page } from "@playwright/test";

// Reviewing Compose's changes in the doc on the dev-only preview route, with
// the API mocked at the same-origin proxy (DESIGN.md: Diffs). Compose is
// wide-screen only, so this runs on desktop.

const DOC_ID = "00000000-0000-4000-8000-000000000001";

type Block = { id: string; type: "text"; markdown: string };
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
  blocks: [
    { id: "b1", type: "text", markdown: "# First section\n\nPages map to frames." },
    { id: "b2", type: "text", markdown: "An aside to remove." },
  ],
};

const SESSION = {
  id: "cs1",
  doc_id: DOC_ID,
  created_at: "2026-12-23T10:00:00Z",
  updated_at: "2026-12-23T10:00:00Z",
};

function change(position: number, summary: string, payload: Record<string, unknown>) {
  return {
    id: `pc${position + 1}`,
    session_id: SESSION.id,
    doc_id: DOC_ID,
    position,
    kind: payload.kind,
    change: payload,
    summary,
    prompt: "Tighten it",
    status: "proposed",
    base_revision: 3,
    created_at: "2026-12-23T10:00:00Z",
    decided_at: null,
  };
}

const CHANGES = [
  change(0, "Name the frames", {
    kind: "edit_text",
    anchor: { block_id: "b1", start: 30, end: 36, quote: "frames", prefix: "", suffix: "." },
    markdown: "page frames",
  }),
  change(1, "Add a summary", {
    kind: "insert_block",
    after_block_id: "b1",
    block: { id: "nb1", type: "text", markdown: "A short summary." },
  }),
  change(2, "Drop the aside", { kind: "delete_block", block_id: "b2" }),
];

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Applies a change the way the server would, closely enough for the screen. */
function apply(doc: Doc, id: string): Doc {
  const proposed = CHANGES.find((c) => c.id === id)!.change as Record<string, unknown>;
  let blocks = doc.blocks;
  if (proposed.kind === "edit_text") {
    blocks = blocks.map((b) =>
      b.id === "b1" ? { ...b, markdown: b.markdown.replace("frames", "page frames") } : b,
    );
  } else if (proposed.kind === "insert_block") {
    const at = blocks.findIndex((b) => b.id === "b1") + 1;
    blocks = [...blocks.slice(0, at), proposed.block as Block, ...blocks.slice(at)];
  } else {
    blocks = blocks.filter((b) => b.id !== "b2");
  }
  return { ...doc, blocks, revision: doc.revision + 1 };
}

async function mockApi(page: Page) {
  let current = DOC;
  const log = { accepted: [] as { id: string; body: unknown }[], rejected: [] as string[] };
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}`, (route) => route.fulfill({ json: current }));
  await page.route("**/api/backend/workspaces/w1/stacks", (route) => route.fulfill({ json: [] }));
  await page.route(`**/api/backend/docs/${DOC_ID}/compose/stream`, (route) =>
    route.fulfill({
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      body:
        sse("progress", { step: "reading" }) +
        sse("done", { session: SESSION, message: "I've proposed three changes.", changes: CHANGES }),
    }),
  );
  await page.route("**/api/backend/compose/changes/*/accept", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    log.accepted.push({ id, body: route.request().postDataJSON() });
    current = apply(current, id);
    const decided = { ...CHANGES.find((c) => c.id === id)!, status: "accepted" };
    return route.fulfill({ json: { doc: current, change: decided } });
  });
  await page.route("**/api/backend/compose/changes/*/reject", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    log.rejected.push(id);
    return route.fulfill({ json: { ...CHANGES.find((c) => c.id === id)!, status: "rejected" } });
  });
  return log;
}

async function propose(page: Page, theme: "dark" | "light" = "dark") {
  await page.goto("/dev/doc");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");
  if (theme === "light") {
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
  }
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "Message Compose" });
  await prompt.fill("Tighten it");
  await prompt.press("Control+Enter");
  await expect(page.getByText("I've proposed three changes.")).toBeVisible();
}

const card = (page: Page, n: number) =>
  page.getByRole("group", { name: new RegExp(`^Change ${n}: `) });

test.describe("Reviewing Compose's changes", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Compose is wide-screen only");
  });

  test("shows each change below its block with the removed and added text", async ({ page }) => {
    await mockApi(page);
    await propose(page);

    await expect(card(page, 1)).toHaveAccessibleName("Change 1: edit text");
    await expect(card(page, 1).locator("del")).toHaveText("Removed: frames");
    await expect(card(page, 1).locator("ins")).toHaveText("Added: page frames");
    await expect(card(page, 2)).toContainText("A short summary.");
    await expect(card(page, 3).locator("del")).toHaveText("Removed: An aside to remove.");
    await expect(page.getByRole("banner").getByText("3 proposed changes")).toBeVisible();
  });

  test("accepts from the keyboard on the doc's revision, then accepts the rest in order", async ({
    page,
  }) => {
    const log = await mockApi(page);
    await propose(page);

    await card(page, 1).getByRole("button", { name: "Reject change 1" }).focus();
    await page.keyboard.press("Tab");
    const accept = card(page, 1).getByRole("button", { name: "Accept change 1" });
    await expect(accept).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(card(page, 1)).toHaveCount(0);
    expect(log.accepted).toEqual([{ id: "pc1", body: { revision: 3 } }]);
    await expect(page.getByRole("article")).toContainText("Pages map to page frames.");
    // Focus moves on to the next change.
    await expect(card(page, 2)).toBeFocused();

    await page.getByRole("banner").getByRole("button", { name: "Accept all" }).click();
    await expect(card(page, 3)).toHaveCount(0);
    expect(log.accepted.map((a) => a.body)).toEqual([
      { revision: 3 },
      { revision: 4 },
      { revision: 5 },
    ]);
    await expect(page.getByRole("article")).toContainText("A short summary.");
    await expect(page.getByRole("article")).not.toContainText("An aside to remove.");
    await expect(page.getByRole("textbox", { name: "Message Compose" })).toBeFocused();
  });

  test("rejects a change and leaves the doc", async ({ page }) => {
    const log = await mockApi(page);
    await propose(page);

    await card(page, 3).getByRole("button", { name: "Reject change 3" }).click();

    await expect(card(page, 3)).toHaveCount(0);
    expect(log.rejected).toEqual(["pc3"]);
    expect(log.accepted).toEqual([]);
    await expect(page.getByRole("article")).toContainText("An aside to remove.");
    await expect(page.getByRole("banner").getByText("2 proposed changes")).toBeVisible();
  });

  for (const [theme, colours] of [
    [
      "dark",
      {
        deleted: "rgb(255, 138, 138)",
        inserted: "rgb(126, 226, 168)",
        accent: "rgb(110, 123, 255)",
      },
    ],
    [
      "light",
      { deleted: "rgb(180, 35, 24)", inserted: "rgb(10, 107, 59)", accent: "rgb(65, 82, 240)" },
    ],
  ] as const) {
    test(`uses the ${theme} diff colours and focus ring`, async ({ page }) => {
      await mockApi(page);
      await propose(page, theme);

      await expect(card(page, 1).locator("del")).toHaveCSS("color", colours.deleted);
      await expect(card(page, 1).locator("ins")).toHaveCSS("color", colours.inserted);
      await expect(card(page, 1).locator("del")).toHaveCSS("text-decoration-line", "line-through");

      await card(page, 1).getByRole("button", { name: "Reject change 1" }).focus();
      await page.keyboard.press("Tab");
      const accept = card(page, 1).getByRole("button", { name: "Accept change 1" });
      await expect(accept).toBeFocused();
      await expect(accept).toHaveCSS("outline-style", "solid");
      await expect(accept).toHaveCSS("outline-color", colours.accent);
    });
  }
});
