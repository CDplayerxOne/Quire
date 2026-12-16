import { expect, test, type Page, type Route } from "@playwright/test";

// The Claude API key settings on their dev-only preview route, with the API
// mocked at /api/backend (no backend or sign-in in e2e).

const KEY = "sk-ant-api03-e2e-test-key-abcd";
const NO_KEY = { provider: "anthropic", saved: false, last_four: null, updated_at: null };
const SAVED = {
  provider: "anthropic",
  saved: true,
  last_four: "abcd",
  updated_at: "2026-12-16T12:00:00Z",
};

type Handlers = Partial<Record<"GET" | "PUT" | "DELETE", (route: Route) => Promise<void>>>;

async function mockApiKey(page: Page, handlers: Handlers) {
  await page.route("**/api/backend/me/api-keys/anthropic", async (route) => {
    const method = route.request().method() as keyof Handlers;
    const handler = handlers[method];
    if (handler) await handler(route);
    else await route.fulfill({ status: 405, json: { detail: "Method not allowed" } });
  });
}

async function useLightTheme(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

async function heightOf(page: Page, locator: ReturnType<Page["locator"]>) {
  const b = await locator.boundingBox();
  if (!b) throw new Error("element is not visible");
  return b.height;
}

test.describe("Claude API key settings", () => {
  test("saves a key from the keyboard", async ({ page }) => {
    let sent: unknown;
    await mockApiKey(page, {
      GET: (route) => route.fulfill({ json: NO_KEY }),
      PUT: async (route) => {
        sent = route.request().postDataJSON();
        await route.fulfill({ json: SAVED });
      },
    });
    await page.goto("/dev/settings");
    const field = page.getByLabel("Claude API key");
    await expect(field).toBeVisible();

    await page.keyboard.press("Tab"); // Back
    await page.keyboard.press("Tab");
    await expect(field).toBeFocused();
    await page.keyboard.type(KEY);
    await page.keyboard.press("Enter");

    await expect(page.getByText("Key ending in abcd")).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("Key saved.");
    expect(sent).toEqual({ api_key: KEY });
    await expect(page.getByRole("button", { name: "Replace key" })).toBeFocused();
    expect(page.url()).not.toContain(KEY);
  });

  test("deletes a key after confirming", async ({ page }) => {
    let deletes = 0;
    await mockApiKey(page, {
      GET: (route) => route.fulfill({ json: SAVED }),
      DELETE: async (route) => {
        deletes += 1;
        await route.fulfill({ status: 204 });
      },
    });
    await page.goto("/dev/settings");

    await page.getByRole("button", { name: "Delete key" }).click();
    await expect(
      page.getByText("Delete this key? Quire can't write or answer until you add another."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(deletes).toBe(0);

    await page.getByRole("button", { name: "Delete key" }).click();

    await expect(page.getByRole("status")).toHaveText("Key deleted.");
    await expect(page.getByLabel("Claude API key")).toBeFocused();
    expect(deletes).toBe(1);
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`uses 44px targets and the accent focus ring in ${theme}`, async ({ page }) => {
      await mockApiKey(page, { GET: (route) => route.fulfill({ json: NO_KEY }) });
      await page.goto("/dev/settings");
      if (theme === "light") await useLightTheme(page);

      const back = page.getByRole("link", { name: "Back" });
      const field = page.getByLabel("Claude API key");
      const save = page.getByRole("button", { name: "Save key" });
      await expect(field).toBeVisible();
      for (const target of [back, field, save]) {
        expect(await heightOf(page, target)).toBeGreaterThanOrEqual(44);
      }

      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(save).toBeFocused();
      await expect(save).toHaveCSS("outline-style", "solid");
      await expect(save).toHaveCSS("outline-width", "2px");
      await expect(save).toHaveCSS("outline-color", accent);
    });
  }
});

test.describe("Claude API key settings at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const [label, status] of [
    ["without a key", NO_KEY],
    ["with a saved key", SAVED],
  ] as const) {
    test(`fits without sideways scrolling ${label}`, async ({ page }) => {
      await mockApiKey(page, { GET: (route) => route.fulfill({ json: status }) });
      await page.goto("/dev/settings");
      await expect(page.getByRole("heading", { name: "Claude API key" })).toBeVisible();
      await expect(
        page.getByRole("button", { name: status.saved ? "Delete key" : "Save key" }),
      ).toBeVisible();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    });
  }
});

test("sends signed-out visitors from /settings to sign in", async ({ page }) => {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fsettings$/);
});
