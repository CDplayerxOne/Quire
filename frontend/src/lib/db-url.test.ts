// @vitest-environment node
import { describe, expect, it } from "vitest";

import { toPgConnectionString } from "./db-url";

// The backend's DATABASE_URL is in SQLAlchemy form; node-postgres needs a plain one.
describe("toPgConnectionString", () => {
  it.each([
    ["postgresql+psycopg://u:p@db:5432/quire", "postgresql://u:p@db:5432/quire"],
    ["postgresql+psycopg2://u:p@db/quire", "postgresql://u:p@db/quire"],
    ["postgresql+asyncpg://u:p@db/quire?sslmode=require", "postgresql://u:p@db/quire?sslmode=require"],
    ["postgres+psycopg://u:p@db/quire", "postgres://u:p@db/quire"],
  ])("strips the driver from %s", (input, expected) => {
    expect(toPgConnectionString(input)).toBe(expected);
  });

  it.each(["postgresql://u:p@db/quire", "postgres://u:p@db/quire"])(
    "keeps %s as it is",
    (url) => {
      expect(toPgConnectionString(url)).toBe(url);
    },
  );

  it("leaves a driver-like string in the password alone", () => {
    expect(toPgConnectionString("postgresql://u:a+psycopg@db/quire")).toBe(
      "postgresql://u:a+psycopg@db/quire",
    );
  });

  it.each([undefined, "", "   "])("throws a clear error for %j", (url) => {
    expect(() => toPgConnectionString(url)).toThrow(/Set DATABASE_URL/);
  });

  it("rejects a URL that isn't Postgres", () => {
    expect(() => toPgConnectionString("mysql://u:p@db/quire")).toThrow(/DATABASE_URL/);
  });
});
