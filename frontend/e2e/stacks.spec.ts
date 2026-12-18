import { expect, test } from "@playwright/test";

test("shows the workspace's text sources in Stacks", async ({ page }) => {
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({
      json: [{ public_id: "w1", name: "Course notes" }],
    }),
  );
  await page.route("**/api/backend/workspaces/w1/stacks", (route) =>
    route.fulfill({
      json: [{ id: "s1", title: "Probability notes", kind: "text", chunk_count: 4 }],
    }),
  );
  await page.goto("/dev/stacks");
  await expect(page.getByRole("heading", { name: "Stacks" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Sources in Course notes" })).toBeVisible();
  await expect(page.getByRole("row", { name: "Probability notes Text 4" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Docs" })).toHaveAttribute(
    "href",
    "/docs?workspace=w1",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
