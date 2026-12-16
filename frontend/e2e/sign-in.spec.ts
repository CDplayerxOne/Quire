import { expect, test } from "@playwright/test";

// The sign-in page (DESIGN.md: Buttons, Accessibility). Better Auth and Google are
// stubbed with page.route, so this needs no credentials, no database and never
// reaches Google.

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

  test("puts Google first, then the password form with 44px fields", async ({ page }) => {
    await page.goto("/sign-in");
    const buttons = page.getByRole("main").getByRole("button");
    await expect(buttons).toHaveText(["Continue with Google", "Sign in"]);
    for (const field of [
      page.getByLabel("Username or email"),
      page.getByLabel("Password"),
      page.getByRole("button", { name: "Sign in" }),
    ]) {
      const box = await field.boundingBox();
      expect(box?.height).toBe(44);
    }
  });

  test("signs in with a username and goes to the callback", async ({ page }) => {
    let body: unknown;
    await page.route("**/api/auth/sign-in/username", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ json: { redirect: false, token: "t", user: { id: "u1" } } });
    });

    await page.goto("/sign-in?callbackURL=%2Fdashboard");
    await page.getByLabel("Username or email").fill("ada_l");
    await page.getByLabel("Password").fill("correct horse battery");
    const next = page.waitForRequest((request) => new URL(request.url()).pathname === "/dashboard");
    await page.getByRole("button", { name: "Sign in" }).click();

    await next;
    expect(body).toEqual({ username: "ada_l", password: "correct horse battery" });
  });

  test("signs in with an email", async ({ page }) => {
    let body: unknown;
    await page.route("**/api/auth/sign-in/email", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ status: 401, json: { code: "INVALID_EMAIL_OR_PASSWORD" } });
    });

    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill("ada@example.com");
    await page.getByLabel("Password").fill("wrong password");
    await page.getByRole("button", { name: "Sign in" }).click();

    const message = "That email or password isn't right. Check them and try again.";
    await expect(page.getByText(message)).toBeVisible();
    expect(body).toMatchObject({ email: "ada@example.com", password: "wrong password" });
    // The button was disabled while waiting; focus goes to the field to fix,
    // which reads the message once, as its description. It isn't an alert too.
    const password = page.getByLabel("Password");
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAccessibleDescription(message);
    await expect(page.getByRole("alert").filter({ hasText: message })).toHaveCount(0);
  });

  test("reads wrong details when Enter submitted from the password", async ({ page }) => {
    await page.route("**/api/auth/sign-in/username", (route) =>
      route.fulfill({ status: 401, json: { code: "INVALID_USERNAME_OR_PASSWORD" } }),
    );

    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill("ada_l");
    const password = page.getByLabel("Password");
    await password.fill("wrong password");
    // Enter leaves focus on the password. The form still has to move focus there
    // again, or a screen reader reads nothing: the message isn't a live region.
    await password.evaluate((input) => {
      input.addEventListener("focus", () => (input.dataset.refocused = "true"));
    });
    await password.press("Enter");

    const message = "That username or password isn't right. Check them and try again.";
    await expect(page.getByText(message)).toBeVisible();
    await expect(password).toHaveAttribute("data-refocused", "true");
    await expect(password).toBeFocused();
    await expect(password).toHaveAccessibleDescription(message);
  });

  for (const theme of ["dark", "light"] as const) {
    test(`marks wrong details with a text-coloured border in ${theme}`, async ({ page }) => {
      await page.route("**/api/auth/sign-in/username", (route) =>
        route.fulfill({ status: 401, json: { code: "INVALID_USERNAME_OR_PASSWORD" } }),
      );

      await page.goto("/sign-in");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const identifier = page.getByLabel("Username or email");
      const password = page.getByLabel("Password");
      const before = await identifier.evaluate((input) => getComputedStyle(input).borderTopColor);
      await identifier.fill("ada_l");
      await password.fill("wrong password");
      await page.getByRole("button", { name: "Sign in" }).click();

      const wrong = "That username or password isn't right. Check them and try again.";
      const message = page.locator("p").filter({ hasText: wrong });
      await expect(message).toBeVisible();
      await expect(message.locator("svg.lucide-circle-alert")).toBeVisible();
      await expect(password).toHaveAccessibleDescription(wrong);
      await expect(page.getByRole("alert").filter({ hasText: wrong })).toHaveCount(0);

      // --q-text as a computed colour, read from an element that uses it.
      const textColour = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--q-text)";
        document.body.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      });
      expect(textColour).toBe(theme === "dark" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)");
      for (const field of [identifier, password]) {
        await expect(field).toHaveAttribute("aria-invalid", "true");
        await expect(field).toHaveCSS("border-top-color", textColour);
        // The inset ring makes the border read 2px without moving anything.
        const shadow = await field.evaluate((input) => getComputedStyle(input).boxShadow);
        expect(shadow).toContain(`${textColour} 0px 0px 0px 1px inset`);
        const box = await field.boundingBox();
        expect(box?.height).toBe(44);
      }
      expect(before).not.toBe(textColour);
      await expect(message).toHaveCSS("color", textColour);

      // The focused field keeps the accent focus ring on top of the error style.
      await expect(password).toBeFocused();
      await expect(password).toHaveCSS("outline-style", "solid");
      await expect(password).toHaveCSS("outline-width", "2px");
      await expect(password).toHaveCSS("outline-offset", "2px");
      await expect(password).toHaveCSS(
        "outline-color",
        theme === "dark" ? "rgb(110, 123, 255)" : "rgb(65, 82, 240)",
      );
    });
  }

  test("creates an account, and explains a taken username", async ({ page }) => {
    let body: unknown;
    await page.route("**/api/auth/sign-up/email", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ status: 400, json: { code: "USERNAME_IS_ALREADY_TAKEN" } });
    });

    await page.goto("/sign-in?callbackURL=%2Fdashboard");
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/sign-in\?mode=sign-up&callbackURL=%2Fdashboard$/);
    await expect(page).toHaveTitle("Create an account · Quire");
    await expect(
      page.getByRole("heading", { level: 1, name: "Create your Quire account" }),
    ).toBeVisible();

    await page.getByLabel("Username").fill("ada_l");
    await page.getByLabel("Email").fill("ada@example.com");
    await page.getByLabel("Password").fill("correct horse battery");
    await page.getByRole("button", { name: "Create account" }).click();

    const taken = "That username is taken. Try another.";
    await expect(page.getByText(taken)).toBeVisible();
    await expect(page.getByLabel("Username")).toBeFocused();
    // The username's hint follows the message in its description.
    await expect(page.getByLabel("Username")).toHaveAccessibleDescription(
      /^That username is taken\. Try another\. /,
    );
    await expect(page.getByRole("alert").filter({ hasText: taken })).toHaveCount(0);
    expect(body).toEqual({
      username: "ada_l",
      name: "ada_l",
      email: "ada@example.com",
      password: "correct horse battery",
    });
    await page.getByRole("link", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fdashboard$/);
  });
});
