// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// DESIGN.md: components read tokens and never hard-code colours.
// Quire components are checked here; legacy RE:ZERO ones join as they're replaced.
const componentsDir = fileURLToPath(new URL(".", import.meta.url));
const CHECKED = ["auth", "brand", "shell", "ui/button.tsx"];

const RAW_COLOUR = [
  { name: "hex colour", pattern: /#[0-9a-fA-F]{3,8}\b/ },
  { name: "rgb()/rgba()", pattern: /\brgba?\(/ },
  { name: "hsl()/hsla()", pattern: /\bhsla?\(/ },
  { name: "arbitrary colour class", pattern: /-\[(#|rgb|hsl|oklch|color:)/ },
];

function sourceFiles(path: string): string[] {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((entry) => sourceFiles(join(path, entry)));
}

const files = CHECKED.flatMap((entry) => sourceFiles(join(componentsDir, entry))).filter(
  (file) => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file),
);

describe("Quire components", () => {
  it("are found", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((file) => [relative(componentsDir, file), file]))(
    "%s uses no raw colours",
    (_name, file) => {
      const source = readFileSync(file, "utf8");
      for (const { name, pattern } of RAW_COLOUR) {
        expect(source, name).not.toMatch(pattern);
      }
    },
  );
});
