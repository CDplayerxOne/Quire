import { describe, expect, it } from "vitest";

import { cn, getStreamingMarkdown } from "./utils";

describe("cn", () => {
  it("joins class names and drops falsy values", () => {
    expect(cn("a", false, undefined, "b")).toBe("a b");
  });

  it("lets later Tailwind classes win over conflicting earlier ones", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
  });
});

describe("getStreamingMarkdown", () => {
  const unterminated = "Intro\n```ts\nconst a = 1;";

  it("returns content unchanged when not streaming", () => {
    expect(getStreamingMarkdown(unterminated, false)).toBe(unterminated);
  });

  it("closes an unterminated code fence while streaming", () => {
    expect(getStreamingMarkdown(unterminated, true)).toBe(
      `${unterminated}\n\n\`\`\``,
    );
  });

  it("leaves balanced fences alone while streaming", () => {
    const balanced = "```ts\nconst a = 1;\n```";
    expect(getStreamingMarkdown(balanced, true)).toBe(balanced);
  });
});
