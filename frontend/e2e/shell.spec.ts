import { expect, test, type Page } from "@playwright/test";

// The app shell on its dev-only preview route (DESIGN.md: Layout, Rail, Top bar).

async function useLightTheme(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

async function box(page: Page, locator: ReturnType<Page["locator"]>) {
  const b = await locator.boundingBox();
  if (!b) throw new Error("element is not visible");
  return b;
}

test.describe("App shell", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dev/shell");
  });

  test("has a 64px rail with 44px round Docs and Stacks buttons", async ({ page }) => {
    const rail = page.getByRole("navigation", { name: "Workspace" });
    expect((await box(page, rail)).width).toBe(64);
    for (const name of ["Docs", "Stacks"]) {
      const link = rail.getByRole("link", { name });
      const b = await box(page, link);
      expect(b.width).toBe(44);
      expect(b.height).toBe(44);
    }
    await expect(rail.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows a 2px accent focus ring on Docs in ${theme}`, async ({ page }) => {
      if (theme === "light") await useLightTheme(page);
      const docs = page.getByRole("link", { name: "Docs" });
      await page.keyboard.press("Tab"); // skip link
      await page.keyboard.press("Tab");
      await expect(docs).toBeFocused();
      await expect(docs).toHaveCSS("outline-style", "solid");
      await expect(docs).toHaveCSS("outline-width", "2px");
      await expect(docs).toHaveCSS("outline-offset", "2px");
      await expect(docs).toHaveCSS("outline-color", accent);
    });
  }

  test("uses the light ground in the light theme", async ({ page }) => {
    await useLightTheme(page);
    await expect(page.getByRole("navigation", { name: "Workspace" })).toHaveCSS(
      "background-color",
      "rgb(255, 255, 255)",
    );
    await expect(page.getByRole("banner")).toHaveCSS(
      "border-bottom-color",
      "rgb(240, 240, 240)",
    );
  });

  test("moves focus to main with the skip link", async ({ page }) => {
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    // not-sr-only resets padding, so the link must set its own on focus.
    await expect(skip).toHaveCSS("padding-left", "12px");
    await expect(skip).toHaveCSS("padding-top", "8px");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
  });

  test("opens the workspace switcher with Enter and closes it with Escape", async ({
    page,
  }) => {
    const switcher = page.getByRole("button", { name: "Preview workspace" });
    await switcher.focus();
    await page.keyboard.press("Enter");
    await expect(switcher).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("link", { name: "Second workspace" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(switcher).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("link", { name: "Second workspace" })).toBeHidden();
    await expect(switcher).toBeFocused();
  });
});

test.describe("App shell at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("doesn't scroll sideways and keeps top-bar controls 44px tall", async ({ page }) => {
    await page.goto("/dev/shell");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);

    const rail = page.getByRole("navigation", { name: "Workspace" });
    expect((await box(page, rail)).width).toBe(64);

    const header = page.getByRole("banner");
    for (const control of [
      header.getByRole("button", { name: "Preview workspace" }),
      header.getByRole("button", { name: "New doc" }),
    ]) {
      await expect(control).toBeVisible();
      expect((await box(page, control)).height).toBeGreaterThanOrEqual(44);
    }
  });

  test("keeps the open switcher on screen", async ({ page }) => {
    await page.goto("/dev/shell");
    const switcher = page.getByRole("button", { name: "Preview workspace" });
    await switcher.click();
    // The rail's links are a list too, so find the switcher's by its aria-controls.
    const list = page.locator(`[id="${await switcher.getAttribute("aria-controls")}"]`);
    const b = await box(page, list);
    expect(b.x + b.width).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});

test.describe("App shell with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("doesn't animate the rail links", async ({ page }) => {
    await page.goto("/dev/shell");
    const duration = await page
      .getByRole("link", { name: "Stacks" })
      .evaluate((link) => getComputedStyle(link).transitionDuration);
    for (const part of duration.split(",")) {
      expect(parseFloat(part)).toBeLessThanOrEqual(0.00001);
    }
  });
});

for (const theme of ["dark", "light"] as const) {
  test(`the account disclosure is reachable and stays on screen in ${theme}`, async ({ page }) => {
    await page.goto("/dev/shell");
    if (theme === "light") await useLightTheme(page);
    const account = page.getByRole("button", { name: "Account" });
    await account.focus();
    await page.keyboard.press("Enter");
    const settings = page.getByRole("link", { name: "Settings" });
    await page.keyboard.press("Tab");
    await expect(settings).toBeFocused();
    await expect(settings).toBeInViewport({ ratio: 1 });
    const signOut = page.getByRole("button", { name: "Sign out" });
    await expect(signOut).toBeInViewport({ ratio: 1 });
    for (const target of [account, settings, signOut]) {
      expect((await box(page, target)).height).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press("Escape");
    await expect(account).toBeFocused();
    await expect(settings).toBeHidden();
  });
}
