// @vitest-environment node
import { describe, expect, it } from "vitest";

import { safeCallbackURL } from "./safe-redirect";

// Open-redirect guard: only same-site paths survive.
describe("safeCallbackURL", () => {
  it.each(["/", "/dashboard", "/w/1/docs?tab=2#top", "/search?q=a%2Fb", "/docs/a%20b"])(
    "keeps %s",
    (path) => {
      expect(safeCallbackURL(path)).toBe(path);
    },
  );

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
    "/\nevil",
    "/\u0085evil",
    // Encoded slashes and backslashes in the path turn into "//" or "/\" wherever
    // something decodes the path before redirecting, and Better Auth refuses them,
    // so keeping one would make every sign-in attempt fail.
    "/%2F%2Fevil.example",
    "/%2fevil.example",
    "/%5C%5Cevil.example",
    "/%5cevil.example",
    "/a/b%2Fc",
  ])("falls back to / for %j", (value) => {
    expect(safeCallbackURL(value)).toBe("/");
  });
});
