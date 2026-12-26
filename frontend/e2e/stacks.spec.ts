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

test("can paste a source, keep it on rejection, and retry without a duplicate submission", async ({
  page,
}) => {
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ public_id: "w1", name: "Course notes" }] }),
  );
  const attempts: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/backend/workspaces/w1/stacks", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1)
      return route.fulfill({ status: 422, json: { detail: "Rejected" } });
    await gate;
    return route.fulfill({
      status: 201,
      json: { id: "s1", title: "Sampling notes", kind: "text", chunk_count: 2 },
    });
  });
  await page.goto("/dev/stacks");
  await page.getByRole("button", { name: "Paste text" }).click();
  const title = page.getByRole("textbox", { name: "Title" });
  const body = page.getByRole("textbox", { name: "Source text" });
  await expect(title).toBeFocused();
  await title.fill("Sampling notes");
  await body.fill(
    "A sample from the population.\nUse independent observations.",
  );
  await page.getByRole("button", { name: "Add source" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "rejected" }),
  ).toBeVisible();
  await expect(body).toHaveValue(/independent observations/);
  const form = page.getByRole("form", { name: "Paste text" });
  await form.evaluate((el) => {
    (el as HTMLFormElement).requestSubmit();
    (el as HTMLFormElement).requestSubmit();
  });
  await expect(
    page.getByRole("button", { name: "Adding source…" }),
  ).toBeDisabled();
  await expect(body).toBeDisabled();
  release();
  await expect(
    page.getByRole("row", { name: "Sampling notes Text 2" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Paste text" })).toBeFocused();
  expect(attempts).toEqual(
    Array(2).fill({
      kind: "text",
      title: "Sampling notes",
      text: "A sample from the population.\nUse independent observations.",
    }),
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
