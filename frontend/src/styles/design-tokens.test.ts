// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// DESIGN.md is the source of truth for tokens; globals.css must not drift from it.
const designMd = readFileSync(
  fileURLToPath(new URL("../../../docs/DESIGN.md", import.meta.url)),
  "utf8",
);
const globalsCss = readFileSync(
  fileURLToPath(new URL("../app/globals.css", import.meta.url)),
  "utf8",
);

type TokenMap = Map<string, string>;

/** The markdown under a heading, up to the next heading of any level. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`${heading}\n`);
  if (start === -1) throw new Error(`DESIGN.md has no heading "${heading}"`);
  const rest = markdown.slice(start + heading.length + 1);
  const next = rest.search(/^#{1,6} /m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Rows like | `--q-ground` | `#000000` | … in a token table. */
function tokenTable(markdown: string): TokenMap {
  const tokens: TokenMap = new Map();
  for (const match of markdown.matchAll(
    /^\|\s*`(--q-[a-z0-9-]+)`\s*\|\s*`(#[0-9A-Fa-f]{6})`/gm,
  )) {
    tokens.set(match[1], match[2].toLowerCase());
  }
  return tokens;
}

// Status rows are keyed by meaning; these are the token names they get in CSS.
const STATUS_NAMES: Record<string, string> = {
  "Possibly stale": "stale",
  "Inserted (diff)": "inserted",
  "Deleted (diff)": "deleted",
  "Destructive action": "destructive",
};

function statusTable(markdown: string): TokenMap {
  const tokens: TokenMap = new Map();
  for (const match of markdown.matchAll(/^\|\s*([^|`]+?)\s*\|(.*)$/gm)) {
    const name = STATUS_NAMES[match[1]];
    if (!name) continue;
    const [text, surface, line] = match[2]
      .split("|")
      .map((cell) => cell.match(/#[0-9A-Fa-f]{6}/)?.[0]?.toLowerCase());
    if (text) tokens.set(`--q-${name}`, text);
    if (surface) tokens.set(`--q-${name}-surface`, surface);
    if (line) tokens.set(`--q-${name}-line`, line);
  }
  return tokens;
}

/** The body of the first top-level CSS block whose selector is exactly `selector`. */
function cssBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{`).exec(css);
  if (!match) throw new Error(`globals.css has no "${selector}" block`);
  let depth = 1;
  let i = match.index + match[0].length;
  const start = i;
  for (; i < css.length && depth > 0; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}") depth--;
  }
  return css.slice(start, i - 1);
}

function declarations(block: string): TokenMap {
  const decls: TokenMap = new Map();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    decls.set(match[1], match[2].trim().toLowerCase());
  }
  return decls;
}

/** WCAG 2 contrast ratio between two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

const darkTokens = tokenTable(section(designMd, "### Dark tokens (default)"));
const lightTokens = tokenTable(section(designMd, "### Light tokens"));
const statusTokens = statusTable(section(designMd, "### Status colours (dark)"));
const lightStatusTokens = statusTable(section(designMd, "### Status colours (light)"));

const rootDecls = declarations(cssBlock(globalsCss, ":root"));
const lightDecls = declarations(cssBlock(globalsCss, '[data-theme="light"]'));
const themeDecls = declarations(cssBlock(globalsCss, "@theme inline"));

describe("DESIGN.md token tables", () => {
  it("are found and parsed", () => {
    expect(darkTokens.size).toBe(16);
    expect(lightTokens.size).toBeGreaterThanOrEqual(9);
    expect(statusTokens.size).toBe(11);
  });

  it("give the light theme a value for every dark token", () => {
    expect([...lightTokens.keys()].sort()).toEqual([...darkTokens.keys()].sort());
  });
});

describe("globals.css", () => {
  it("declares every dark token on :root with the DESIGN.md value", () => {
    for (const [token, value] of darkTokens) {
      expect(rootDecls.get(token), token).toBe(value);
    }
  });

  it("declares every dark status colour on :root", () => {
    for (const [token, value] of statusTokens) {
      expect(rootDecls.get(token), token).toBe(value);
    }
  });

  it("declares every light status colour on [data-theme=light]", () => {
    expect(lightStatusTokens.size).toBeGreaterThan(0);
    for (const [token, value] of lightStatusTokens) {
      expect(lightDecls.get(token), token).toBe(value);
    }
  });

  it("gives the destructive action readable text in both themes", () => {
    // 4.5:1 on the ground and on the surface a button turns on hover.
    for (const decls of [rootDecls, lightDecls]) {
      const text = decls.get("--q-destructive") ?? rootDecls.get("--q-destructive");
      for (const background of ["--q-ground", "--q-surface-3"]) {
        const ground = decls.get(background);
        expect(text && ground && contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("gives diff text readable contrast in both themes", () => {
    // 4.5:1 on the ground, on its own surface and on the callout surface.
    for (const decls of [rootDecls, lightDecls]) {
      for (const status of ["inserted", "deleted"]) {
        const text = decls.get(`--q-${status}`);
        for (const background of ["--q-ground", `--q-${status}-surface`, "--q-surface-3"]) {
          const fill = decls.get(background);
          expect(text && fill && contrast(text, fill), `${status}: ${text} on ${fill}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("gives stale text readable contrast in both themes", () => {
    // 4.5:1 on the ground, on its own surface (Lens's stale block) and on the callout surface.
    for (const decls of [rootDecls, lightDecls]) {
      const text = decls.get("--q-stale");
      for (const background of ["--q-ground", "--q-stale-surface", "--q-surface-3"]) {
        const fill = decls.get(background);
        expect(text && fill && contrast(text, fill), `stale: ${text} on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
      // Muted text (the Sources line) inside a stale block.
      const muted = decls.get("--q-text-muted");
      const surface = decls.get("--q-stale-surface");
      expect(muted && surface && contrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("defines the stale colours for the light theme", () => {
    for (const token of ["--q-stale", "--q-stale-surface", "--q-stale-line"]) {
      expect(lightStatusTokens.has(token), token).toBe(true);
    }
  });

  it("gives Lens's trace mark at least 3:1 against the ground in both themes", () => {
    for (const decls of [rootDecls, lightDecls]) {
      const trace = decls.get("--q-trace");
      const ground = decls.get("--q-ground");
      expect(trace && ground && contrast(trace, ground), `${trace} on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("defines the diff colours for the light theme", () => {
    for (const token of ["inserted", "deleted"].flatMap((s) => [`--q-${s}`, `--q-${s}-surface`, `--q-${s}-line`])) {
      expect(lightStatusTokens.has(token), token).toBe(true);
    }
  });

  it("declares every light token on [data-theme=light]", () => {
    for (const [token, value] of lightTokens) {
      expect(lightDecls.get(token), token).toBe(value);
    }
  });

  it("maps every --q-* token into the Tailwind theme", () => {
    const mapped = new Set(
      [...themeDecls.values()].flatMap((value) =>
        [...value.matchAll(/var\((--q-[a-z0-9-]+)\)/g)].map((m) => m[1]),
      ),
    );
    for (const token of rootDecls.keys()) {
      if (token.startsWith("--q-")) expect(mapped.has(token), token).toBe(true);
    }
  });

  it("exposes the token colours under the class names components use", () => {
    expect(themeDecls.get("--color-ground")).toBe("var(--q-ground)");
    expect(themeDecls.get("--color-fg")).toBe("var(--q-text)");
    expect(themeDecls.get("--color-body")).toBe("var(--q-text-body)");
    expect(themeDecls.get("--color-muted")).toBe("var(--q-text-muted)");
    expect(themeDecls.get("--color-accent")).toBe("var(--q-accent)");
  });

  it("uses Instrument Sans and JetBrains Mono for the font families", () => {
    expect(themeDecls.get("--font-sans")).toMatch(/^var\(--font-instrument-sans\)/);
    expect(themeDecls.get("--font-mono")).toMatch(/^var\(--font-jetbrains-mono\)/);
  });

  it("reads colours in base rules from --q-* tokens so they follow any data-theme", () => {
    // Tailwind resolves @theme's --color-* variables once, on :root, so a base rule
    // using them would keep the root theme's colours inside a [data-theme] subtree.
    const base = cssBlock(globalsCss, "@layer base");
    expect(base).toMatch(/var\(--q-accent\)/);
    expect(base).not.toMatch(/var\(--color-/);
  });

  it("sets the colour scheme for each theme", () => {
    expect(rootDecls.size).toBeGreaterThan(0);
    expect(cssBlock(globalsCss, ":root")).toMatch(/color-scheme:\s*dark/);
    expect(cssBlock(globalsCss, '[data-theme="light"]')).toMatch(
      /color-scheme:\s*light/,
    );
  });
});
