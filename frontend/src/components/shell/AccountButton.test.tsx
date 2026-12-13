import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AccountButton } from "./AccountButton";

describe("AccountButton", () => {
  it("is a button named Account that shows the person's initials", () => {
    render(<AccountButton name="Sam Lee" />);
    const button = screen.getByRole("button", { name: "Account" });
    expect(button).toHaveTextContent("SL");
  });

  it("uses at most two initials", () => {
    render(<AccountButton name="ada byron king lovelace" />);
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent(/^AL$/);
  });

  it("uses one initial for a single name", () => {
    render(<AccountButton name="  Sam  " />);
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent(/^S$/);
  });

  it("is still named Account, with no initials, when there's no name", () => {
    render(<AccountButton />);
    const button = screen.getByRole("button", { name: "Account" });
    expect(button).toHaveTextContent(/^$/);
    expect(button.querySelector("svg")).not.toBeNull();
  });

  it("treats a blank name as no name", () => {
    render(<AccountButton name="   " />);
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent(/^$/);
  });
});
