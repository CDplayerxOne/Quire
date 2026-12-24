import { expect, test, type Page } from "@playwright/test";

// A citation's link opens the source page with the cited chunks marked
// (DESIGN.md: Stacks source, Citations). The API is mocked at the proxy.

const TEXT = "Pages map to frames.\n\n".concat(
  "The TLB caches translations, and a miss walks the page table. ",
  "y".repeat(160),
  "\n\nThe end.",
);
const PASSAGE_START = TEXT.indexOf("The TLB");
const PASSAGE_END = TEXT.indexOf("\n\nThe end.");

const SOURCE = {
  id: "s1",
  workspace_id: "w1",
  kind: "text",
  title: "Lecture 8: Paging",
  text: TEXT,
  chunk_count: 3,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  index_status: "indexed",
  index_error: null,
  indexed_at: "2026-12-20T10:01:00Z",
  chunks: [
    { id: "c1", position: 0, start: 0, end: 20, content_hash: "h1" },
    { id: "c2", position: 1, start: PASSAGE_START, end: PASSAGE_END, content_hash: "h2" },
    { id: "c3", position: 2, start: PASSAGE_END + 2, end: TEXT.length, content_hash: "h3" },
  ],
};

async function mockApi(page: Page) {
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Course notes" }] }),
  );
  await page.route("**/api/backend/stacks/s1", (route) => route.fulfill({ json: SOURCE }));
}

const ACCENT = { dark: "rgb(110, 123, 255)", light: "rgb(65, 82, 240)" } as const;

test.describe("Stacks cited passage", () => {
  for (const theme of ["dark", "light"] as const) {
    test(`marks and focuses the cited passage (${theme})`, async ({ page }) => {
      await mockApi(page);
      await page.goto("/dev/stacks/source?chunks=c2");
      const mark = page.locator("mark#cited-passage");
      await expect(mark).toBeVisible();
      await expect(mark).toBeFocused();
      await expect(mark).toHaveText(TEXT.slice(PASSAGE_START, PASSAGE_END));
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await expect(mark).toHaveCSS("outline-color", ACCENT[theme]);
      await expect(mark).toHaveCSS("outline-style", "solid");
    });
  }

  test("says the passage changed when a cited chunk is gone", async ({ page }) => {
    await mockApi(page);
    await page.goto("/dev/stacks/source?chunks=c2,gone");
    await expect(page.getByRole("status").filter({ hasText: "changed" })).toHaveText(
      "This passage has changed since it was cited. Here's the source as it is now.",
    );
    await expect(page.locator("mark#cited-passage")).toBeVisible();
  });

  test("fits a 390px phone with a passage marked", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone", "phone layout only");
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page);
    await page.goto("/dev/stacks/source?chunks=c2");
    await expect(page.locator("mark#cited-passage")).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
});
