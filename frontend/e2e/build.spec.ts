import { expect, test, type Page } from "@playwright/test";

// Building a new doc from a brief on the dev-only preview route, with the API
// mocked at the same-origin proxy (DESIGN.md: New doc build). The build is
// offered from 640px up; phones get a pointer back to Docs.

const DOC_ID = "00000000-0000-4000-8000-000000000009";

const DOC = {
  id: DOC_ID,
  workspace_id: "w1",
  title: "Midterm study guide",
  revision: 1,
  created_at: "2026-12-24T10:00:00Z",
  updated_at: "2026-12-24T10:00:00Z",
  blocks: [
    { id: "b1", type: "text", markdown: "A guide to the first half of the course." },
    { id: "b2", type: "text", markdown: "## CPU scheduling\n\nRound robin gives each job a slice." },
  ],
};

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const EVENTS =
  sse("progress", { step: "reading" }) +
  ": keep-alive\n\n" +
  sse("progress", { step: "thinking" }) +
  sse("progress", { step: "writing" }) +
  sse("title", { title: DOC.title }) +
  sse("section_start", { index: 0, heading: "" }) +
  sse("section", { index: 0, heading: "", markdown: DOC.blocks[0].markdown }) +
  sse("section_start", { index: 1, heading: "CPU scheduling" }) +
  sse("section", { index: 1, heading: "CPU scheduling", markdown: DOC.blocks[1].markdown });

async function mockApi(page: Page, { finish = true }: { finish?: boolean } = {}) {
  const bodies: unknown[] = [];
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route("**/api/backend/workspaces/w1/stacks", (route) =>
    route.fulfill({
      json: [
        { id: "s1", title: "Lecture 8 slides", kind: "pdf", chunk_count: 12 },
        { id: "s2", title: "OSTEP ch. 18", kind: "text", chunk_count: 30 },
      ],
    }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}`, (route) => route.fulfill({ json: DOC }));
  await page.route("**/api/backend/workspaces/w1/docs/build/stream", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      // Without done, the stream ends early: the screen shows what it got and an error.
      body: EVENTS + (finish ? sse("done", DOC) : ""),
    });
  });
  return bodies;
}

test.describe("Build a doc", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "The build is offered from 640px up");
  });

  test("builds from a brief and a picked source, all from the keyboard, then opens the doc", async ({
    page,
  }) => {
    const bodies = await mockApi(page);
    await page.goto("/dev/build");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What should this doc be?");
    await expect(page.getByRole("banner")).toContainText("New doc");

    const brief = page.getByRole("textbox", { name: "Describe the doc" });
    await brief.focus();
    await page.keyboard.type("A midterm study guide");

    const source = page.getByRole("button", { name: /OSTEP ch\. 18/ });
    await source.focus();
    await page.keyboard.press("Space");
    await expect(source).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "Build doc" }).focus();
    await page.keyboard.press("Enter");

    // The dev preview mocks the data API, not the destination's auth guard.
    await expect(page).toHaveURL(new RegExp(`/sign-in\\?callbackURL=.*${DOC_ID}`));
    expect(bodies).toEqual([{ brief: "A midterm study guide", source_ids: ["s2"] }]);
  });

  test("shows the sections it wrote when the stream ends early, and keeps the brief", async ({
    page,
  }) => {
    await mockApi(page, { finish: false });
    await page.goto("/dev/build");
    const brief = page.getByRole("textbox", { name: "Describe the doc" });
    await brief.fill("A midterm study guide");
    await page.getByRole("button", { name: "Build doc" }).click();

    // Next's route announcer is an alert too, so look for this one by its text.
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "The build lost its connection before it finished. Try again." }),
    ).toBeVisible();
    const sections = page.getByRole("list", { name: "Sections" }).getByRole("listitem");
    await expect(sections).toHaveText(["✓ Introduction done", "✓ CPU scheduling done"]);
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(preview.getByRole("heading", { level: 2 })).toHaveText("Midterm study guide");
    await expect(preview.getByRole("heading", { level: 3 })).toHaveText("CPU scheduling");
    await expect(brief).toHaveValue("A midterm study guide");
    await expect(page.getByRole("button", { name: "Build doc" })).toBeFocused();
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the focus ring in the ${theme} theme`, async ({ page }) => {
      await mockApi(page);
      await page.goto("/dev/build");
      if (theme === "light") {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
      }
      const brief = page.getByRole("textbox", { name: "Describe the doc" });
      await brief.fill("A guide");
      await expect(page.getByRole("button", { name: /Lecture 8 slides/ })).toBeVisible();
      await brief.focus();
      for (const control of [
        page.getByRole("button", { name: /Lecture 8 slides/ }),
        page.getByRole("button", { name: /OSTEP ch\. 18/ }),
        page.getByRole("button", { name: "Build doc" }),
        page.getByRole("button", { name: "start from a blank page" }),
      ]) {
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused();
        await expect(control).toHaveCSS("outline-style", "solid");
        await expect(control).toHaveCSS("outline-color", accent);
      }
    });
  }

  test("fits at 1024px without scrolling sideways, with a 44px Build doc", async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/dev/build");
    const build = page.getByRole("button", { name: "Build doc" });
    await expect(build).toBeVisible();
    expect((await build.boundingBox())?.height).toBe(44);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});

test("phones get a pointer back to Docs instead of the form", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "Phones only");
  await mockApi(page);
  await page.goto("/dev/build");
  await expect(page.getByText("Build a doc on a larger screen.")).toBeVisible();
  const back = page.getByRole("link", { name: "Back to Docs" });
  await expect(back).toHaveAttribute("href", "/docs?workspace=w1");
  expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole("textbox", { name: "Describe the doc" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Build doc" })).toBeHidden();
});

test("/docs/new sends signed-out visitors to sign in and back to the build", async ({ page }) => {
  // The static segment wins over /docs/[docId]: that page would drop ?workspace.
  await page.goto("/docs/new?workspace=w1");
  await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fdocs%2Fnew%3Fworkspace%3Dw1$/);
});
