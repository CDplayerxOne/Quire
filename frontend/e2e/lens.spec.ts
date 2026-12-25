import { expect, test, type Page } from "@playwright/test";

// Lens on the dev-only doc preview, with the API mocked at the same-origin
// proxy (DESIGN.md: Lens marks). Lens shows at every width, phones included.

const DOC_ID = "00000000-0000-4000-8000-000000000001";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_OLD = "0".repeat(64);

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
      markdown: "Pages map to frames, so each process sees its own address space.",
      sources: [{ chunk_id: "k1", source_id: "s1", content_hash: HASH_A }],
    },
    {
      id: "b2",
      type: "text",
      markdown: "Swapping moves pages out to disk when memory runs short.",
      sources: [{ chunk_id: "k9", source_id: "s2", content_hash: HASH_OLD }],
    },
    { id: "b3", type: "text", markdown: "A paragraph written by hand." },
  ],
};

function source(id: string, title: string, text: string, chunkId: string, hash: string) {
  return {
    id,
    workspace_id: "w1",
    kind: "text",
    title,
    text,
    chunk_count: 1,
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    index_status: "indexed",
    chunks: [{ id: chunkId, position: 0, start: 0, end: text.length, content_hash: hash }],
  };
}

async function mockApi(page: Page) {
  const fetched: string[] = [];
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}`, (route) => route.fulfill({ json: DOC }));
  await page.route("**/api/backend/stacks/s1", (route) => {
    fetched.push("s1");
    return route.fulfill({
      json: source("s1", "Lecture 7 slides", "Pages map to frames.", "k1", HASH_A),
    });
  });
  await page.route("**/api/backend/stacks/s2", (route) => {
    fetched.push("s2");
    return route.fulfill({
      // Re-imported since the block was written: its chunk's text changed.
      json: source("s2", "Textbook ch. 9", "Swapping writes pages out.", "k9", HASH_B),
    });
  });
  return fetched;
}

const lensToggle = (page: Page) =>
  page.getByRole("banner").getByRole("button", { name: "Lens", exact: true });

test.describe("Lens", () => {
  test("shows each block's sources and marks a stale one", async ({ page }) => {
    const fetched = await mockApi(page);
    await page.goto("/dev/doc");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Preview doc");
    expect(fetched).toEqual([]);

    await lensToggle(page).click();
    await expect(lensToggle(page)).toHaveAttribute("aria-pressed", "true");

    const grounded = page.locator('[data-lens-block="b1"]');
    const text = grounded.getByText("Pages map to frames, so each process");
    await expect(text).toBeVisible();
    // The trace mark: a dotted underline on the block's text.
    const style = await text.evaluate((el) => {
      const root = el.closest("div")!;
      const css = getComputedStyle(root);
      return {
        line: css.textDecorationLine,
        style: css.textDecorationStyle,
        offset: css.textUnderlineOffset,
      };
    });
    expect(style).toEqual({ line: "underline", style: "dotted", offset: "5px" });

    await expect(grounded.getByText("Sources", { exact: true })).toBeVisible();
    const first = grounded.getByRole("button", { name: "Source 1: Lecture 7 slides" });
    await first.focus();
    await expect(grounded.getByRole("link", { name: "Open in Stacks" })).toHaveAttribute(
      "href",
      "/stacks/s1?chunks=k1",
    );

    const stale = page.locator('[data-lens-block="b2"]');
    await expect(
      stale.getByText("A source this came from has changed since it was written."),
    ).toBeVisible();
    await expect(stale.getByRole("link", { name: "See what changed" })).toHaveAttribute(
      "href",
      "/stacks/s2?chunks=k9",
    );
    const height = await stale
      .getByRole("link", { name: "See what changed" })
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(height).toBeGreaterThanOrEqual(44);

    await expect(page.locator('[data-block-id="b3"]').getByText("Sources")).toHaveCount(0);
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the accent focus ring on the Lens toggle in ${theme}`, async ({ page }) => {
      await mockApi(page);
      await page.goto("/dev/doc");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const toggle = lensToggle(page);
      await toggle.focus();
      await expect(toggle).toHaveCSS("outline-style", "solid");
      await expect(toggle).toHaveCSS("outline-width", "2px");
      await expect(toggle).toHaveCSS("outline-color", accent);
    });
  }

  test("is offered at 390px and fits without scrolling sideways", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dev/doc");
    await expect(lensToggle(page)).toBeVisible();
    await lensToggle(page).click();
    await expect(
      page.getByText("A source this came from has changed since it was written."),
    ).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});
