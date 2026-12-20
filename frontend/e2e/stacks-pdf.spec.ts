import { expect, test } from "@playwright/test";

for (const scenario of ["lost completion", "failed transfer"] as const) {
  test(`PDF import: ${scenario}`, async ({ page, context }) => {
    const calls: string[] = [];
    let saved = false;
    const storage = "https://storage.test.invalid";
    await context.addCookies([
      { url: storage, name: "should-not-send", value: "fixture" },
    ]);
    const base = "**/api/backend/workspaces/w1/stacks";
    await page.route("**/api/backend/workspaces", (r) =>
      r.fulfill({ json: [{ public_id: "w1", name: "Notes" }] }),
    );
    await page.route(base, (r) =>
      r.fulfill({
        json: saved
          ? [{ id: "p", kind: "pdf", title: "Datapath", chunk_count: 2 }]
          : [],
      }),
    );
    await page.route(base + "/uploads", (r) => {
      calls.push("ticket");
      expect(r.request().postDataJSON()).toEqual({
        content_type: "application/pdf",
      });
      return r.fulfill({
        json: {
          upload_id: "u1",
          url: storage + "/stage",
          fields: { key: "fixture", "Content-Type": "application/pdf" },
          max_bytes: 20971520,
        },
      });
    });
    await page.route(storage + "/stage", async (r) => {
      const req = r.request();
      calls.push("transfer");
      const headers = await req.allHeaders();
      expect(headers.cookie).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      const body = req.postDataBuffer()?.toString() ?? "";
      expect(body).toMatch(
        /name="key"[\s\S]+name="Content-Type"[\s\S]+name="file"; filename="Datapath.pdf"/,
      );
      await r.fulfill({
        status: scenario === "failed transfer" ? 403 : 204,
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    });
    await page.route(base + "/uploads/u1/complete", async (r) => {
      calls.push("complete");
      expect(r.request().postDataJSON()).toEqual({ title: "Datapath" });
      if (!saved) {
        saved = true;
        return r.abort("failed");
      }
      await r.fulfill({ json: { id: "p" } });
    });
    await page.goto("/dev/stacks");
    await page
      .getByLabel("PDF file")
      .setInputFiles({
        name: "Datapath.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4 synthetic transport bytes"),
      });
    await page.getByRole("button", { name: "Import PDF" }).click();
    if (scenario === "failed transfer") {
      await expect(page.locator("form").getByRole("alert")).toContainText(
        "No import was started",
      );
      expect(calls).toEqual(["ticket", "transfer"]);
    } else {
      await expect(page.locator("form").getByRole("alert")).toContainText("Retry");
      await page.getByRole("button", { name: "Retry import" }).click();
      await expect(page.getByText("PDF added to Stacks.")).toBeVisible();
      await expect(
        page.getByRole("row", { name: "Datapath pdf 2" }),
      ).toHaveCount(1);
      expect(calls).toEqual(["ticket", "transfer", "complete", "complete"]);
    }
  });
}
