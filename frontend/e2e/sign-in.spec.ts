import { expect, test } from "@playwright/test";

// The sign-in page (DESIGN.md: Buttons, Accessibility). Better Auth and Google are
// stubbed with page.route, so this needs no credentials and never reaches Google.

const GOOGLE_URL = "https://accounts.google.com/o/oauth2/v2/auth?client_id=e2e";

test.describe("Sign in", () => {
  test("loads with a heading and a 44px Google button", async ({ page }) => {
    const response = await page.goto("/sign-in");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Quire" })).toBeVisible();
    const button = page.getByRole("button", { name: "Continue with Google" });
    await expect(button).toBeEnabled();
    const box = await button.boundingBox();
    expect(box?.height).toBe(44);
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the accent focus ring on the button in ${theme}`, async ({ page }) => {
      await page.goto("/sign-in");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const button = page.getByRole("button", { name: "Continue with Google" });
      await expect(button).toBeEnabled();
      await button.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("outline-style", "solid");
      await expect(button).toHaveCSS("outline-width", "2px");
      await expect(button).toHaveCSS("outline-color", accent);
    });
  }

  test("sends the browser to Google", async ({ page }) => {
    let body: unknown;
    await page.route("**/api/auth/sign-in/social", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ json: { url: GOOGLE_URL, redirect: true } });
    });
    await page.route("https://accounts.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }),
    );

    await page.goto("/sign-in?callbackURL=%2Fdashboard");
    await page.getByRole("button", { name: "Continue with Google" }).click();

    await page.waitForURL(/^https:\/\/accounts\.google\.com\//);
    expect(body).toMatchObject({ provider: "google", callbackURL: "/dashboard" });
  });

  test("explains a failed sign-in", async ({ page }) => {
    await page.route("**/api/auth/sign-in/social", (route) =>
      route.fulfill({ status: 500, json: { message: "Internal error" } }),
    );

    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Continue with Google" }).click();

    // Next.js adds its own (empty) route announcer with role="alert", so match by text.
    await expect(
      page.getByRole("alert").filter({ hasText: "Couldn't sign in with Google. Try again." }),
    ).toBeVisible();
  });
});
