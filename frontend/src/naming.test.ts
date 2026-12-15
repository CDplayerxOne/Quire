// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sources live in Stacks, never "the Vault" (SPEC §10, decided 2026-12-13).
// This guards the docs, the READMEs and the frontend against the old name
// creeping back, and holds the writing rule: no article, singular verb.

const frontendDir = resolve(__dirname, "..");
const repoDir = resolve(frontendDir, "..");
const thisFile = resolve(__dirname, "naming.test.ts");

function filesUnder(
  dir: string,
  extensions: string[],
  recursive = true,
): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return recursive ? filesUnder(path, extensions, recursive) : [];
    }
    return extensions.some((ext) => name.endsWith(ext)) ? [path] : [];
  });
}

const scanned = [
  ...filesUnder(repoDir, [".md"], false),
  ...filesUnder(frontendDir, [".md"], false),
  ...filesUnder(join(repoDir, "backend"), [".md"], false),
  ...filesUnder(join(repoDir, "docs"), [".md", ".html"]),
  ...filesUnder(join(frontendDir, "src"), [""]),
  ...filesUnder(join(frontendDir, "e2e"), [""]),
].filter((path) => path !== thisFile);

describe("naming", () => {
  it("scans the docs and the frontend", () => {
    expect(scanned.length).toBeGreaterThan(10);
  });

  it("never says Vault: sources live in Stacks", () => {
    const offenders = scanned
      .map((path) => relative(repoDir, path))
      .filter(
        (path) =>
          /vault/i.test(path) ||
          /vault/i.test(readFileSync(join(repoDir, path), "utf8")),
      );
    expect(offenders).toEqual([]);
  });

  it("writes Stacks with no article and a singular verb", () => {
    const offenders = scanned
      .map((path) => relative(repoDir, path))
      .filter((path) =>
        /\b[Tt]he Stacks\b|\bStacks are\b/.test(
          readFileSync(join(repoDir, path), "utf8"),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
