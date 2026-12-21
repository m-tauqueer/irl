import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../app/ui.css", import.meta.url), "utf8");
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((match) => [match[1]!, match[2]!]));
}
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(left: string, right: string): number {
  const [low, high] = [luminance(left), luminance(right)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

// WCAG 2.2 AA: 4.5 for text, 3 for control edges, focus rings and chart marks.
const TEXT = [["ink", "paper"], ["ink", "card"], ["ink", "chip"], ["muted", "paper"], ["muted", "card"], ["muted", "chip"], ["on-accent", "accent"], ["accent-text", "card"], ["accent-text", "paper"], ["accent-text", "chip"], ["good", "good-bg"], ["good", "card"], ["warn", "warn-bg"], ["bad", "bad-bg"], ["bad", "card"], ["ink", "good-bg"], ["ink", "warn-bg"], ["ink", "bad-bg"]] as const;
const PARTS = [["control-line", "card"], ["control-line", "paper"], ["focus", "paper"], ["focus", "card"], ["data", "card"]] as const;

for (const [theme, selector] of [["light", ":root"], ["dark", "html.dark"]] as const) {
  test(`${theme} tokens meet WCAG AA contrast`, (context) => {
    const palette = tokens(selector);
    for (const [pairs, minimum] of [[TEXT, 4.5], [PARTS, 3]] as const) for (const [front, back] of pairs) {
      const ratio = contrast(palette[front]!, palette[back]!);
      context.diagnostic(`${front} on ${back}: ${ratio.toFixed(2)}`);
      assert.ok(ratio >= minimum, `${theme} ${front} on ${back} is ${ratio.toFixed(2)}, needs ${minimum}`);
    }
  });
}

test("no stylesheet or component loads a remote or bundled font", () => {
  const directory = new URL("../app/", import.meta.url);
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((name) => /\.(css|tsx?)$/.test(name));
  assert.ok(files.includes("shell.css") && files.includes("layout.tsx"));
  for (const name of files) assert.doesNotMatch(readFileSync(new URL(name, directory), "utf8"), /@font-face|@import|url\(|next\/font|fonts\.g/, name);
});
