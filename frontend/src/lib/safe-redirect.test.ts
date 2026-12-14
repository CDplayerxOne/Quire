// @vitest-environment node
import { describe, expect, it } from "vitest";

import { safeCallbackURL } from "./safe-redirect";

// Open-redirect guard: only same-site paths survive.
describe("safeCallbackURL", () => {
  it.each(["/", "/dashboard", "/w/1/docs?tab=2#top", "/a/b%2Fc"])("keeps %s", (path) => {
    expect(safeCallbackURL(path)).toBe(path);
  });

  it.each([
    null,
    undefined,
    "",
    "dashboard",
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    " /dashboard",
    "/\tevil",
  ])("falls back to / for %j", (value) => {
    expect(safeCallbackURL(value)).toBe("/");
  });
});
