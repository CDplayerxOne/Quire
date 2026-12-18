import { expect, test, type Page } from "@playwright/test";

// Reading and editing a doc on its dev-only preview route, with the API mocked
// at the same-origin proxy (DESIGN.md: Typography, Top bar, Edit mode).

const DOC_ID = "00000000-0000-4000-8000-000000000001";

const DOC = {
  id: DOC_ID,
  workspace_id: "w1",
  title: "Preview doc",
  revision: 3,
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  blocks: [
    {
      id: "b1",
      type: "text",
      markdown:
        "# First section\n\nA paragraph long enough to wrap across the reading column, so the column's width shows how long a line can get before it wraps onto the next one.",
    },
    { id: "b2", type: "widget", widget: "address-split", props: {} },
  ],
};

async function mockApi(page: Page) {
  const patches: unknown[] = [];
  let revision = DOC.revision;
  await page.route("**/api/backend/workspaces", (route) =>
    route.fulfill({ json: [{ id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" }] }),
  );
  await page.route(`**/api/backend/docs/${DOC_ID}`, async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as { title: string; blocks: unknown[] };
      patches.push(body);
      revision += 1;
      return route.fulfill({ json: { ...DOC, ...body, revision } });
    }
    return route.fulfill({ json: DOC });
  });
  return patches;
}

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

test.describe("Doc", () => {
  test("reads in a column with the doc's type sizes", async ({ page }, testInfo) => {
    await mockApi(page);
    await page.goto("/dev/doc");
    const phone = testInfo.project.name === "phone";

    const title = page.getByRole("heading", { level: 1, name: "Preview doc" });
    await expect(title).toHaveCSS("font-size", phone ? "34px" : "48px");
    await expect(title).toHaveCSS("font-weight", "600");
    await expect(title).toHaveCSS("font-stretch", "85%");
    // The block's "#" heading moves down to an h2: the title stays the only h1.
    const section = page.getByRole("heading", { level: 2, name: "First section" });
    await expect(section).toHaveCSS("font-size", phone ? "22px" : "26px");
    await expect(section).toHaveCSS("font-stretch", "88%");
    const paragraph = page.getByText(/A paragraph long enough/);
    await expect(paragraph).toHaveCSS("font-size", phone ? "16.5px" : "17.5px");
    expect((await box(page, page.getByRole("article"))).width).toBeLessThanOrEqual(680);
    await expect(page.getByText("This widget can't be shown yet.")).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });

  test("hides Edit on phones", async ({ page }, testInfo) => {
    await mockApi(page);
    await page.goto("/dev/doc");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const edit = page.getByRole("button", { name: "Edit" });
    if (testInfo.project.name === "phone") await expect(edit).toBeHidden();
    else await expect(edit).toBeVisible();
  });

  test("edits from the keyboard and saves with Ctrl+S", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Phones are read-only");
    const patches = await mockApi(page);
    await page.goto("/dev/doc");

    const edit = page.getByRole("button", { name: "Edit" });
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(edit).toHaveAttribute("aria-pressed", "true");

    const block = page.getByRole("textbox", { name: "Text block 1" });
    await block.focus();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Edited.");
    await expect(page.getByRole("status")).toHaveText("Unsaved changes");
    await page.keyboard.press("Control+s");

    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ revision: 3, title: "Preview doc" });
    const blocks = (patches[0] as { blocks: { id: string; markdown?: string }[] }).blocks;
    expect(blocks.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(blocks[0]).toEqual({ ...DOC.blocks[0], markdown: `${DOC.blocks[0].markdown} Edited.` });
    // Blocks that can't be edited yet go back exactly as they came.
    expect(blocks[1]).toEqual(DOC.blocks[1]);
  });

  for (const [theme, accent] of [
    ["dark", "rgb(110, 123, 255)"],
    ["light", "rgb(65, 82, 240)"],
  ] as const) {
    test(`shows the accent focus ring on Edit and Save in ${theme}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name === "phone", "Phones are read-only");
      await mockApi(page);
      await page.goto("/dev/doc");
      if (theme === "light") await useLightTheme(page);

      const edit = page.getByRole("button", { name: "Edit" });
      await edit.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("textbox", { name: "Title" }).fill("Renamed");
      const save = page.getByRole("button", { name: "Save" });
      for (const control of [save, edit]) {
        await control.focus();
        await expect(control).toHaveCSS("outline-style", "solid");
        await expect(control).toHaveCSS("outline-width", "2px");
        await expect(control).toHaveCSS("outline-color", accent);
      }
    });
  }

});

// Leaving by the frame's own links asks with the browser's confirm while edits
// are unsaved (DESIGN.md, Edit mode). Phones are read-only, so desktop only.
test.describe("Doc with unsaved edits", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === "phone", "Phones are read-only");
  });

  async function editDoc(page: Page) {
    await page.goto("/dev/doc");
    await page.getByRole("button", { name: "Edit" }).click();
    const block = page.getByRole("textbox", { name: "Text block 1" });
    await block.press("Control+End");
    await block.pressSequentially(" Edited.");
    await expect(page.getByRole("status")).toHaveText("Unsaved changes");
    return block;
  }

  const LEAVE_MESSAGE = "You have unsaved changes. Leave this doc without saving them?";

  test("asks before leaving by the rail", async ({ page }) => {
    await mockApi(page);
    const block = await editDoc(page);
    const stacks = page.getByRole("link", { name: "Stacks" });

    const messages: string[] = [];
    page.once("dialog", (dialog) => {
      messages.push(dialog.message());
      void dialog.dismiss();
    });
    await stacks.click();
    await expect.poll(() => messages).toEqual([LEAVE_MESSAGE]);
    await expect(page).toHaveURL(/\/dev\/doc$/);
    await expect(block).toHaveValue(/ Edited\.$/);

    // Accept every dialog from here: the confirm, and the browser's own
    // leave warning if the redirect to sign-in ever loads a whole page.
    const accepted: string[] = [];
    page.on("dialog", (dialog) => {
      accepted.push(dialog.type());
      void dialog.accept();
    });
    await stacks.click();
    await expect(page).not.toHaveURL(/\/dev\/doc/);
    expect(accepted[0]).toBe("confirm");
  });

  test("New doc asks first and cancelling sends no POST", async ({ page }) => {
    await mockApi(page);
    const posts: string[] = [];
    await page.route("**/api/backend/workspaces/w1/docs", (route) => {
      posts.push(route.request().method());
      return route.fulfill({ status: 201, json: { ...DOC, id: "new1" } });
    });
    const block = await editDoc(page);

    let asked = 0;
    page.once("dialog", (dialog) => {
      asked += 1;
      void dialog.dismiss();
    });
    await page.getByRole("button", { name: "New doc" }).click();
    await expect.poll(() => asked).toBe(1);
    await expect(block).toHaveValue(/ Edited\.$/);
    await expect(page.getByRole("button", { name: "New doc" })).toBeEnabled();
    expect(posts).toEqual([]);
  });

  test("switching workspace asks first", async ({ page }) => {
    await mockApi(page);
    await page.route("**/api/backend/workspaces", (route) =>
      route.fulfill({
        json: [
          { id: 1, public_id: "w1", user_id: 1, name: "Preview workspace" },
          { id: 2, public_id: "w2", user_id: 1, name: "Second workspace" },
        ],
      }),
    );
    const block = await editDoc(page);

    let asked = 0;
    page.once("dialog", (dialog) => {
      asked += 1;
      void dialog.dismiss();
    });
    await page.getByRole("button", { name: "Preview workspace" }).click();
    await page.getByRole("link", { name: "Second workspace" }).click();
    await expect.poll(() => asked).toBe(1);
    await expect(page).toHaveURL(/\/dev\/doc$/);
    await expect(block).toHaveValue(/ Edited\.$/);
  });

  test("no question without unsaved edits", async ({ page }) => {
    await mockApi(page);
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await page.goto("/dev/doc");
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible();
    await page.getByRole("link", { name: "Stacks" }).click();
    await expect(page).not.toHaveURL(/\/dev\/doc/);
    expect(dialogs).toEqual([]);
  });
});

for (const succeeds of [true, false]) {
  test(`locks an open draft during New doc and ${succeeds ? "opens the new doc on success" : "preserves the draft on failure"}`, async ({ page }, info) => {
    test.skip(info.project.name === "phone", "Phones are read-only");
    await mockApi(page);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let requests = 0;
    const createdId = "00000000-0000-4000-8000-000000000002";
    await page.route("**/api/backend/workspaces/w1/docs", async (route) => {
      requests++;
      await pending;
      await route.fulfill(succeeds
        ? { status: 201, json: { ...DOC, id: createdId } }
        : { status: 503, json: { detail: "Try again" } });
    });
    await page.goto("/dev/doc");
    await page.getByRole("button", { name: "Edit" }).click();
    const title = page.getByRole("textbox", { name: "Title" });
    if (!succeeds) {
      await title.fill("An unsaved title");
      page.once("dialog", (dialog) => dialog.accept());
    }
    await page.getByRole("button", { name: "New doc" }).click();
    try {
      await expect.poll(() => requests).toBe(1);
      await expect(page.getByRole("button", { name: "Creating doc…" })).toBeDisabled();
      await expect(title).toBeDisabled();
      await expect(page.getByRole("textbox", { name: "Text block 1" })).toBeDisabled();
    } finally {
      release();
    }
    if (succeeds) {
      // The dev preview mocks the data API, not the destination's auth guard.
      await expect(page).toHaveURL(new RegExp(`/sign-in\\?callbackURL=.*${createdId}`));
    } else {
      await expect(page.getByText("Couldn't create a doc.", { exact: false })).toBeVisible();
      await expect(title).toHaveValue("An unsaved title");
      await expect(title).toBeEnabled();
      await title.fill("Ready to keep editing");
      await expect(title).toHaveValue("Ready to keep editing");
    }
  });
}

// A tablet: wide enough to edit, with a touch screen. Only the phone project
// emulates touch, so pointer: coarse applies there.
test.describe("Doc on a touch tablet", () => {
  test.use({ viewport: { width: 900, height: 1000 } });

  test("gives Edit and Save 44px targets", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone", "Needs touch emulation");
    await mockApi(page);
    await page.goto("/dev/doc");
    const edit = page.getByRole("button", { name: "Edit" });
    await edit.click();
    await page.getByRole("textbox", { name: "Title" }).fill("Renamed");
    for (const control of [edit, page.getByRole("button", { name: "Save" })]) {
      expect((await box(page, control)).height).toBeGreaterThanOrEqual(44);
    }
  });
});

test("/docs sends signed-out visitors to sign in", async ({ page }) => {
  await page.goto("/docs");
  await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fdocs$/);
});

test("/docs/<id> sends signed-out visitors to sign in", async ({ page }) => {
  await page.goto("/docs/abc");
  await expect(page).toHaveURL(/\/sign-in\?callbackURL=%2Fdocs%2Fabc$/);
});

test("a pending sign-out freezes the draft and leaves focus on retry after failure", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "Phones are read-only");
  await mockApi(page);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route("**/api/auth/sign-out", async (route) => {
    requests++;
    await delayed;
    await route.fulfill({ status: 503, json: { message: "Try again" } });
  });
  await page.goto("/dev/doc");
  await page.getByRole("button", { name: "Edit" }).click();
  const title = page.getByRole("textbox", { name: "Title" });
  await title.fill("My unsaved draft");
  await page.getByRole("button", { name: "Account" }).focus();
  await page.keyboard.press("Enter");
  page.once("dialog", (dialog) => dialog.accept());
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await signOut.focus();
  await page.keyboard.press("Enter");
  try {
    await expect.poll(() => requests).toBe(1);
    // Inert inputs can't receive focus or keystrokes while the request is outstanding.
    await page.locator("main input").first().evaluate((el) => (el as HTMLElement).focus());
    await expect(page.getByRole("button", { name: "Signing out…" })).toBeFocused();
    await page.keyboard.press("Enter");
    expect(requests).toBe(1);
  } finally {
    release();
  }
  const rail = page.getByRole("navigation", { name: "Workspace" });
  await expect(rail.getByRole("alert")).toContainText("Couldn't sign out");
  await expect(signOut).toBeFocused();
  await expect(title).toHaveValue("My unsaved draft");
  await title.fill("Still editable");
  await expect(title).toHaveValue("Still editable");
});
