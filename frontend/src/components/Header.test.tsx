import { render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { describe, expect, it, vi } from "vitest";

import Header from "./Header";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));

// The legacy RE:ZERO header must stay out of pages that bring their own shell.
describe("Header", () => {
  it.each(["/workspace/1", "/dev/shell", "/sign-in"])("is hidden on %s", (path) => {
    vi.mocked(usePathname).mockReturnValue(path);
    render(<Header />);
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
  });

  it("shows on other pages", () => {
    vi.mocked(usePathname).mockReturnValue("/");
    render(<Header />);
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });
});
