import { expect, test } from "@playwright/test";

test("home page loads and offers sign-in", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.getByText("Quire is being rebuilt.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
});

// The RE:ZERO pages signed in only through Clerk and are gone.
for (const path of ["/dashboard", "/workspace/x", "/sign-up"]) {
  test(`${path} no longer exists`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);
  });
}
