import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmLeave, LEAVE_MESSAGE } from "./leave-guard";

describe("confirmLeave", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("doesn't ask when nothing is unsaved", () => {
    const confirm = vi.spyOn(window, "confirm");
    expect(confirmLeave(false)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([true, false])("asks with the message and returns the answer (%s)", (answer) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(answer);
    expect(confirmLeave(true)).toBe(answer);
    expect(confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);
  });

  it("asks with a page's own message when given one", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmLeave(true, "Leave Stacks?")).toBe(false);
    expect(confirm).toHaveBeenCalledWith("Leave Stacks?");
  });

  it("says what is lost in plain words", () => {
    expect(LEAVE_MESSAGE).toBe("You have unsaved changes. Leave this doc without saving them?");
  });
});
