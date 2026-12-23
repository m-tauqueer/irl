import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { SIZES, axe, launch, noSidewaysScroll, open, shot } from "./helpers.mjs";

let app;
test.before(async () => { app = await launch("irl_fixture_screens"); });
test.after(() => app?.close());

/** Controls smaller than 44px that are not links inside a sentence. WCAG 2.2 asks for 24px; this project uses 44. */
const smallTargets = (page) => page.evaluate(() => [...document.querySelectorAll("button, select, summary, input:not([type=hidden]):not([type=checkbox]), textarea, .btn, .nav a, .tabbar a, .segments a")]
  .filter((element) => element.getClientRects().length > 0 && !element.classList.contains("skip"))
  .map((element) => ({ name: (element.getAttribute("aria-label") ?? element.textContent ?? element.tagName).slice(0, 40), height: Math.round(element.getBoundingClientRect().height) }))
  .filter((item) => item.height < 44));

const SCREENS = () => {
  const post = (key, metric = "likes") => `${app.scope("northwind", "posts")}/${app.ids.posts[key]}?metric=${metric}`;
  const only = (section, key, range = 30) => `${app.scope("northwind", section)}?range=${range}&accountId=${app.ids.accounts[key]}`;
  return {
    overview: app.scope("northwind"), "overview-account": only("overview", "northwind"), "overview-empty": app.scope("blank"), "overview-manual": only("overview", "fieldNotes", 7),
    posts: app.scope("northwind", "posts"), "posts-manual": only("posts", "fieldNotes"), "posts-empty": app.scope("blank", "posts"),
    "post-ready": post("northwind2"), "post-cold": post("cold"), "post-approximate": post("approximate"), "post-corrected": post("corrected"), "post-gap": post("gap"), "post-none": post("unobserved"), "post-zero": post("zero", "impressions"),
    audience: only("audience", "northwind", 90), "audience-stale": only("audience", "labs"), "audience-none": only("audience", "fieldNotes"),
    accounts: app.scope("northwind", "accounts"), "accounts-empty": app.scope("blank", "accounts"), update: `${app.scope("northwind", "update")}?accountId=${app.ids.accounts.fieldNotes}`, "update-empty": app.scope("blank", "update"), "post-correct": `${post("approximate")}&correct=${app.ids.snapshots.approximate}`, settings: app.scope("northwind", "settings"), "settings-personal": app.scope("alicePersonal", "settings"), analyst: app.scope("northwind", "analyst"), scopes: "/scopes",
    denied: app.scope("cleoPersonal"), "bad-range": `${app.scope("northwind")}?range=custom&from=2020-01-01&to=2026-01-01`,
  };
};

// Each size and theme only reads, in its own browser context, so three run at once.
describe("every screen", { concurrency: 3 }, () => {
  for (const theme of ["light", "dark"]) for (const [size, viewport] of Object.entries(SIZES)) {
    if (size === "reflow" && theme === "dark") continue;
    test(`every screen at ${size} width in ${theme}: axe, no sideways scroll, target size, one h1`, async () => {
      const { page, context } = await app.as("alice", { viewport, colorScheme: theme, reducedMotion: "reduce" });
      const errors = [];
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      page.on("pageerror", (error) => errors.push(String(error)));
      const failures = [];
      for (const [name, path] of Object.entries(SCREENS())) {
        await open(page, path);
        await shot(page, `${name}-${size}-${theme}`);
        for (const check of [() => axe(page, name), () => noSidewaysScroll(page, name), async () => assert.deepEqual(await smallTargets(page), [], `${name}: small targets`), async () => assert.equal(await page.locator("h1").count(), 1, `${name}: h1`)]) {
          try { await check(); } catch (error) { failures.push(`${error.message.split("\n")[0]} ${JSON.stringify(error.actual ?? "").slice(0, 400)}`); }
        }
      }
      assert.deepEqual(failures, []);
      assert.deepEqual(errors, []);
      await context.close();
    });
  }
});
