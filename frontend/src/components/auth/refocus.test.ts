import { afterEach, describe, expect, it, vi } from "vitest";

import { refocus } from "./refocus";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("refocus", () => {
  it("moves focus to the element", () => {
    document.body.innerHTML = "<input id='a' /><input id='b' />";
    const b = document.getElementById("b") as HTMLInputElement;
    document.getElementById("a")?.focus();

    refocus(b);

    expect(document.activeElement).toBe(b);
  });

  it("focuses an element that already has focus again, so it's read again", () => {
    document.body.innerHTML = "<input id='a' />";
    const a = document.getElementById("a") as HTMLInputElement;
    a.focus();
    const focused = vi.fn();
    a.addEventListener("focus", focused);

    refocus(a);

    expect(focused).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(a);
  });

  it("does nothing without an element", () => {
    expect(() => refocus(null)).not.toThrow();
  });
});
