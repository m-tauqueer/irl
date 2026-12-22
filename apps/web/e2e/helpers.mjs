import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFixtureApp } from "../../../scripts/fixture-app.mjs";

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
/** The documented widths: a phone, a small phone reflow width, a tablet and a desktop. */
export const SIZES = { reflow: { width: 320, height: 720 }, narrow: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desktop: { width: 1360, height: 900 } };

export async function launch(databaseName, options = {}) {
  const app = await startFixtureApp({ databaseName, webPort: Number(process.env.IRL_E2E_PORT ?? 3110), apiPort: Number(process.env.IRL_E2E_API_PORT ?? 3111), quiet: true, ...options });
  // The matching cached browser, or the system Chrome. Nothing is downloaded.
  const bundled = chromium.executablePath();
  // Playwright moves Chromium's shared memory to /tmp by default. Compositor crashes were seen while /tmp was full
  // (docs/evidence/p06.md), so it stays in /dev/shm.
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-dev-shm-usage"], ...(existsSync(bundled) ? {} : { channel: "chrome" }) }).catch(async (error) => { await app.stop(); throw error; });
  return {
    ...app, browser,
    async close() { await browser.close(); await app.stop(); },
    /** A separate browser profile signed in through the application's own session function. */
    async as(person, options = {}) {
      const context = await browser.newContext({ baseURL: app.base, viewport: SIZES.desktop, colorScheme: "light", ...options });
      const page = await context.newPage();
      await page.goto(`/api/v1/fixture/login?as=${person}`);
      await page.waitForURL("**/scopes");
      return { context, page };
    },
    scope: (key, section = "overview") => `/scopes/${app.ids.scopes[key]}/${section}`,
  };
}

/** Page text without the shell, for "this scope's data only" checks. */
export const content = (page) => page.locator("#content").innerText();
export const scopeLabel = (page) => page.locator(".scope-name").innerText();
/** Waits until the streamed skeleton is gone. */
export async function ready(page) {
  await page.waitForLoadState("load");
  await page.waitForFunction(() => !document.querySelector("main .skeleton") || location.pathname === "/gallery");
}
export async function open(page, path) { await page.goto(path); await ready(page); }

export async function axe(page, name) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await globalThis.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] });
    return result.violations.map((item) => `${item.id}: ${item.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
  });
  assert.deepEqual(violations, [], `${name}: axe violations`);
}

/** The page itself never scrolls sideways; wide tables scroll inside their own region. */
export async function noSidewaysScroll(page, name) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(extra <= 0, `${name}: the page is ${extra}px wider than the screen`);
}

export async function shot(page, name) {
  const directory = process.env.IRL_E2E_SHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true });
}
