import { expect, test, type Page } from "@playwright/test";

// Compose beside a doc on the dev-only preview route, with the API mocked at
// the same-origin proxy (DESIGN.md: Compose panel). Compose is wide-screen only.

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
    prompt: "Tighten the intro",
    status: "proposed",
    base_revision: 3,
    created_at: "2026-12-23T10:00:00Z",
    decided_at: null,
  };
}

const RESULT = {
  session: SESSION,
  message: "I've proposed two changes. Nothing changes until you accept them.",
  changes: [
    change(0, "Intro shortened", {
      kind: "edit_text",
      anchor: {
        block_id: "b1",
        start: 17,
        end: 28,
        quote: "A paragraph",
        prefix: "# First section\n\n",
        suffix: " long",
      },
      markdown: "One paragraph",
    }),
    change(1, "Summary added", {
      kind: "insert_block",
      after_block_id: "b1",
      block: { id: "nb1", type: "text", markdown: "## Summary\n\nShort." },
    }),
  ],
};

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function mockApi(page: Page, result: unknown = RESULT) {
  const composeBodies: unknown[] = [];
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
  await page.route(`**/api/backend/docs/${DOC_ID}/compose/stream`, (route) => {
    composeBodies.push(route.request().postDataJSON());
    return route.fulfill({
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      body:
        sse("progress", { step: "reading" }) +
        ": keep-alive\n\n" +
        sse("progress", { step: "thinking" }) +
        sse("progress", { step: "writing", changes: 0 }) +
        sse("progress", { step: "writing", changes: 2 }) +
        sse("done", result),
    });
  });
  return composeBodies;
}

test.describe("Compose", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Compose is wide-screen only");
  });

  test("proposes changes from a prompt and the picked sources, all from the keyboard", async ({
    page,
  }) => {
    const bodies = await mockApi(page);
    await page.goto("/dev/doc");

    const toggle = page.getByRole("button", { name: "Compose", exact: true });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");

    const panel = page.getByRole("complementary", { name: "Compose" });
    await expect(panel).toBeVisible();
    expect((await panel.boundingBox())?.width).toBe(400);
    const prompt = panel.getByRole("textbox", { name: "Message Compose" });
    await expect(prompt).toBeFocused();
    await expect(panel.getByText("Open doc: Preview doc")).toBeVisible();

    const source = panel.getByRole("button", { name: /Textbook ch\. 9/ });
    await source.focus();
    await page.keyboard.press("Space");
    await expect(source).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByText("Stacks: 1 source")).toBeVisible();

    await prompt.focus();
    await page.keyboard.type("Tighten the intro");
    await page.keyboard.press("Control+Enter");

    await expect(
      panel.getByText("I've proposed two changes. Nothing changes until you accept them."),
    ).toBeVisible();
    const items = panel.getByRole("list", { name: "Proposed changes" }).getByRole("listitem");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("1. Intro shortened");
    await expect(items.nth(1)).toContainText("2. Summary added");
    await expect(prompt).toHaveValue("");
    expect(bodies).toEqual([{ prompt: "Tighten the intro", source_ids: ["s2"], session_id: null }]);

    // Compose never writes to the doc by itself.
    await expect(page.getByText("A paragraph long enough")).toBeVisible();

    // Two changes are still pending, so closing asks first.
    const asked: string[] = [];
    page.once("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    expect(asked).toEqual(["Close Compose? Changes you haven't accepted won't be shown again."]);
    await expect(toggle).toBeFocused();
  });

  test("fits beside the doc at 1024px without scrolling sideways", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/dev/doc");
    await page.getByRole("button", { name: "Compose", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Compose" })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    // The send button stays on screen at the bottom of the panel.
    await expect(page.getByRole("button", { name: "Send" })).toBeInViewport();
  });

  test("wraps long model text inside the panel", async ({ page }) => {
    const long = `See https://example.com/${"a-very-long-unbroken-path-".repeat(8)}end`;
    await mockApi(page, {
      ...RESULT,
      message: long,
      changes: [{ ...RESULT.changes[0], summary: long }],
    });
    await page.goto("/dev/doc");
    await page.getByRole("button", { name: "Compose", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Compose" });
    const prompt = panel.getByRole("textbox", { name: "Message Compose" });
    await prompt.fill(long);
    await page.keyboard.press("Control+Enter");
    await expect(panel.getByRole("list", { name: "Proposed changes" })).toBeVisible();

    // Nothing in the panel scrolls sideways, however long a word is.
    const sideways = await panel.evaluate((aside) =>
      [aside, ...aside.querySelectorAll("*")].some(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 &&
          ["auto", "scroll"].includes(getComputedStyle(el).overflowX),
      ),
    );
    expect(sideways).toBe(false);
    expect((await panel.boundingBox())?.width).toBe(400);
  });

  test("hides Compose below 1024px", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 900, height: 768 });
    await page.goto("/dev/doc");
    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Compose", exact: true })).toBeHidden();
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the accent focus ring on the Compose toggle in ${theme}`, async ({ page }) => {
      await mockApi(page);
      await page.goto("/dev/doc");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const toggle = page.getByRole("button", { name: "Compose", exact: true });
      await toggle.focus();
      await expect(toggle).toHaveCSS("outline-style", "solid");
      await expect(toggle).toHaveCSS("outline-width", "2px");
      await expect(toggle).toHaveCSS("outline-color", accent);
    });
  }
});

test("hides Compose on phones", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "Phone layout only");
  await mockApi(page);
  await page.goto("/dev/doc");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");
  await expect(page.getByRole("button", { name: "Compose", exact: true })).toBeHidden();
});
