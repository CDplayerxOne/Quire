import { expect, test, type Page } from "@playwright/test";

// One Stacks source on its dev-only preview route, with the API mocked at the
// same-origin proxy (DESIGN.md: Stacks source).

const SOURCE = {
  id: "s1",
  workspace_id: "w1",
  kind: "pdf",
  title: "Lecture 8: Paging",
  text: "Pages map to frames.\n\nA long line that has to wrap inside the reading column: ".concat(
    "x".repeat(200),
  ),
  chunk_count: 12,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  index_status: "indexed",
  index_error: null,
  indexed_at: "2026-12-20T10:01:00Z",
};

async function mockApi(page: Page, source: Record<string, unknown> = SOURCE) {
  const calls: string[] = [];
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Course notes" }] }),
  );
  await page.route("**/api/backend/stacks/s1", async (route) => {
    const method = route.request().method();
    calls.push(method);
    if (method === "DELETE") return route.fulfill({ status: 204 });
    return route.fulfill({ json: source });
  });
  await page.route("**/api/backend/stacks/s1/index", async (route) => {
    calls.push(`${route.request().method()} index`);
    return route.fulfill({ status: 202, json: { ...source, index_status: "pending" } });
  });
  return calls;
}

async function useLightTheme(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

async function height(page: Page, name: string) {
  const b = await page.getByRole("button", { name, exact: true }).first().boundingBox();
  if (!b) throw new Error(`${name} is not visible`);
  return b.height;
}

test.describe("Stacks source", () => {
  test("shows the source and asks before removing it", async ({ page }) => {
    const calls = await mockApi(page);
    await page.goto("/dev/stacks/source");
    await expect(page.getByRole("heading", { level: 1, name: "Lecture 8: Paging" })).toBeVisible();
    await expect(page.getByText("PDF · 12 chunks")).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("Indexed");
    await expect(page.getByRole("link", { name: "Back to Stacks" })).toHaveAttribute(
      "href",
      "/stacks?workspace=w1",
    );

    await page.getByRole("button", { name: "Remove from Stacks" }).click();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Remove from Stacks" })).toBeFocused();
    expect(calls).not.toContain("DELETE");

    await page.getByRole("button", { name: "Remove from Stacks" }).click();
    await page.getByRole("button", { name: "Remove from Stacks" }).first().click();
    await expect.poll(() => calls.includes("DELETE")).toBe(true);
    // The list needs a session, so outside the preview it may ask to sign in first.
    await expect(page).toHaveURL(
      /\/stacks\?workspace=w1$|callbackURL=%2Fstacks%3Fworkspace%3Dw1$/,
    );
  });

  test("indexes a failed source again", async ({ page }) => {
    const calls = await mockApi(page, {
      ...SOURCE,
      index_status: "failed",
      index_error: "Couldn't index this source. Choose Index again in a few minutes.",
    });
    await page.goto("/dev/stacks/source");
    await expect(page.getByRole("status")).toContainText("Not indexed");
    await page.getByRole("button", { name: "Index again" }).click();
    await expect(page.getByRole("status")).toHaveText("Indexing…");
    expect(calls).toContain("POST index");
  });

  test("fits a phone and keeps 44px targets", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone", "phone layout only");
    await mockApi(page, { ...SOURCE, index_status: "failed", index_error: null });
    await page.goto("/dev/stacks/source");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(await height(page, "Index again")).toBeGreaterThanOrEqual(44);
    expect(await height(page, "Remove from Stacks")).toBeGreaterThanOrEqual(44);
    const back = await page.getByRole("link", { name: "Back to Stacks" }).boundingBox();
    expect(back?.height ?? 0).toBeGreaterThanOrEqual(44);
  });

  test("renders in the light theme", async ({ page }) => {
    await mockApi(page);
    await page.goto("/dev/stacks/source");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await useLightTheme(page);
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("color", "rgb(0, 0, 0)");
  });

  test("links each row of a Stacks list to its source", async ({ page }) => {
    await page.route("**/api/backend/workspaces", (route) =>
      route.fulfill({ json: [{ public_id: "w1", name: "Course notes" }] }),
    );
    await page.route("**/api/backend/workspaces/w1/stacks", (route) =>
      route.fulfill({ json: [{ id: "s1", title: "Probability notes", kind: "text", chunk_count: 4 }] }),
    );
    await page.goto("/dev/stacks");
    await expect(page.getByRole("link", { name: "Probability notes" })).toHaveAttribute(
      "href",
      "/stacks/s1",
    );
  });
});
