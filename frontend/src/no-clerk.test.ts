// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Clerk belonged to RE:ZERO. Sign-in is Better Auth now, so nothing may bring it back.
const srcDir = fileURLToPath(new URL(".", import.meta.url));
const THIS_FILE = fileURLToPath(import.meta.url);

function sourceFiles(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((entry) => sourceFiles(join(path, entry)));
}

const files = sourceFiles(srcDir).filter(
  (file) => /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file) && file !== THIS_FILE,
);

describe("source files", () => {
  it("are found", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((file) => [relative(srcDir, file), file]))(
    "%s doesn't import Clerk",
    (_name, file) => {
      expect(readFileSync(file, "utf8")).not.toMatch(/["']@clerk\//);
    },
  );
});

describe("package.json", () => {
  it("doesn't depend on Clerk", () => {
    const pkg = JSON.parse(readFileSync(join(srcDir, "..", "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(names.filter((name) => name.startsWith("@clerk/"))).toEqual([]);
  });
});
