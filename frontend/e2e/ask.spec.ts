import { expect, test, type Page } from "@playwright/test";

// Ask beside a doc on the dev-only preview route, with the API mocked at the
// same-origin proxy (DESIGN.md: Thread card (Ask)). Ask is wide-screen only.

const DOC_ID = "00000000-0000-4000-8000-000000000001";

const DOC = {
  id: DOC_ID,
  workspace_id: "w1",
  title: "Preview doc",
  revision: 3,
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  blocks: [
    {
      id: "b1",
      type: "text",
      markdown:
        "# First section\n\nA paragraph long enough to wrap across the reading column, so the column's width shows how long a line can get before it wraps onto the next one.",
    },
  ],
};

const ANSWER = {
  segments: [
    { text: "A line wraps at the column's edge.", citations: [0] },
    { text: " The column is at most 680px wide.", citations: [1] },
  ],
  citations: [
    {
      source_id: "s1",
      source_title: "Lecture 7 slides",
      chunk_ids: ["c1", "c2"],
      start: 0,
      end: 120,
      excerpt: "Lines wrap at the edge of the column.",
    },
    {
      source_id: "s2",
      source_title: "Textbook ch. 9",
      chunk_ids: ["c9"],
      start: 400,
      end: 610,
      excerpt: "Reading columns stay near 70 characters.",
    },
  ],
  model: "claude-opus-5-5",
};

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function mockApi(page: Page) {
  const askBodies: unknown[] = [];
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}`, (route) => route.fulfill({ json: DOC }));
  await page.route("**/api/backend/workspaces/w1/stacks", (route) =>
    route.fulfill({
      json: [
        { id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 12 },
        { id: "s2", title: "Textbook ch. 9", kind: "text", chunk_count: 30 },
      ],
    }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}/ask/stream`, (route) => {
    askBodies.push(route.request().postDataJSON());
    return route.fulfill({
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      body:
        sse("progress", { step: "reading" }) +
        ": keep-alive\n\n" +
        sse("progress", { step: "thinking" }) +
        sse("progress", { step: "writing" }) +
        sse("text", { text: "A line wraps" }) +
        sse("text", { text: " at the column's edge." }) +
        sse("done", ANSWER),
    });
  });
  return askBodies;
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

test.describe("Ask", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Ask is wide-screen only");
  });

  test("asks about a selection and shows a cited answer that links to its passage", async ({
    page,
  }) => {
    const bodies = await mockApi(page);
    await page.goto("/dev/doc");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");

    await selectInParagraph(page, "A paragraph long enough to wrap");
    await page.getByRole("button", { name: "Ask about the selected text" }).click();

    const panel = page.getByRole("complementary", { name: "Ask" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("A paragraph long enough to wrap")).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "Ask a question" })).toBeFocused();
    await panel.getByRole("button", { name: /Lecture 7 slides/ }).click();

    await panel.getByRole("textbox", { name: "Ask a question" }).fill("Why does it wrap?");
    await panel.getByRole("button", { name: "Ask", exact: true }).click();

    await expect(panel.getByText("A line wraps at the column's edge.")).toBeVisible();
    const first = panel.getByRole("button", { name: "Source 1: Lecture 7 slides" });
    await expect(first).toBeVisible();
    await expect(panel.getByRole("button", { name: "Source 2: Textbook ch. 9" })).toBeVisible();

    await first.focus();
    await expect(page.getByText("Lines wrap at the edge of the column.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open in Stacks" })).toHaveAttribute(
      "href",
      "/stacks/s1?chunks=c1,c2",
    );

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      question: "Why does it wrap?",
      quote: { block_id: "b1", text: "A paragraph long enough to wrap" },
      source_ids: ["s1"],
      history: [],
    });
  });

  test("asks about the doc from the top bar, all from the keyboard", async ({ page }) => {
    await mockApi(page);
    await page.goto("/dev/doc");

    const toggle = page.getByRole("banner").getByRole("button", { name: "Ask", exact: true });
    await toggle.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("complementary", { name: "Ask" });
    await expect(panel.getByText("About this doc")).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "Ask a question" })).toBeFocused();

    await page.keyboard.type("What is this doc about?");
    await page.keyboard.press("Control+Enter");
    await expect(panel.getByText("A line wraps at the column's edge.")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  test("fits beside the doc at 1024px without scrolling sideways", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/dev/doc");
    await page.getByRole("banner").getByRole("button", { name: "Ask", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Ask" });
    await expect(panel).toBeVisible();

    expect((await panel.boundingBox())?.width).toBe(320);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });

  test("hides Ask below 1024px", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 900, height: 768 });
    await page.goto("/dev/doc");
    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(
      page.getByRole("banner").getByRole("button", { name: "Ask", exact: true }),
    ).toBeHidden();
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the accent focus ring on the Ask toggle in ${theme}`, async ({ page }) => {
      await mockApi(page);
      await page.goto("/dev/doc");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const toggle = page.getByRole("banner").getByRole("button", { name: "Ask", exact: true });
      await toggle.focus();
      await expect(toggle).toHaveCSS("outline-style", "solid");
      await expect(toggle).toHaveCSS("outline-width", "2px");
      await expect(toggle).toHaveCSS("outline-color", accent);
    });
  }
});

test("hides Ask on phones", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "Phone layout only");
  await mockApi(page);
  await page.goto("/dev/doc");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Ask", exact: true }),
  ).toBeHidden();
});
