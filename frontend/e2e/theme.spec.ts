import { expect, test, type Page } from "@playwright/test";

async function useLightTheme(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

async function focusFirstElementWithKeyboard(page: Page) {
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Tab");
  const focused = page.locator(":focus-visible").first();
  await expect(focused).toBeVisible();
  return focused;
}

test.describe("Quire theme", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("is dark by default", async ({ page }) => {
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      "rgb(0, 0, 0)",
    );
  });

  test("switches to light with data-theme", async ({ page }) => {
    await useLightTheme(page);
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      "rgb(255, 255, 255)",
    );
  });

  test("uses Instrument Sans", async ({ page }) => {
    const family = await page
      .locator("body")
      .evaluate((body) => getComputedStyle(body).fontFamily);
    expect(family).toContain("Instrument Sans");
  });

  test("shows a 2px accent focus ring offset by 2px", async ({ page }) => {
    const focused = await focusFirstElementWithKeyboard(page);
    await expect(focused).toHaveCSS("outline-style", "solid");
    await expect(focused).toHaveCSS("outline-width", "2px");
    await expect(focused).toHaveCSS("outline-offset", "2px");
    await expect(focused).toHaveCSS("outline-color", "rgb(110, 123, 255)");
  });

  test("uses the light accent for the focus ring in light", async ({ page }) => {
    await useLightTheme(page);
    const focused = await focusFirstElementWithKeyboard(page);
    await expect(focused).toHaveCSS("outline-color", "rgb(65, 82, 240)");
  });
});
