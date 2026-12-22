import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, ready, shot } from "./helpers.mjs";

// P06.S03.T01: keyboard, focus, motion, loading and failure states. Layout, labels and targets are in screens.e2e.mjs.
let app;
test.before(async () => { app = await launch("irl_fixture_accessibility"); });
test.after(() => app?.close());

const slow = (ms) => fetch(`${app.api}/fixture/delay?scope=${app.ids.scopes.northwind}&ms=${ms}`, { method: "POST" });
const focused = (page) => page.evaluate(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const x = Math.min(Math.max(box.left + Math.min(box.width / 2, 40), 1), innerWidth - 1);
  // Some part of the focused control must be on top: not under the top bar, the bottom bar or off the screen.
  const visible = [0.1, 0.5, 0.9].some((part) => {
    const y = box.top + box.height * part;
    const top = y > 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
    return top !== null && element.contains(top);
  });
  element.dataset.stop ??= String(document.querySelectorAll("[data-stop]").length);
  return { id: element.dataset.stop, name: (element.getAttribute("aria-label") || element.closest("label")?.textContent || element.textContent || element.tagName).trim().slice(0, 50), visible, ring: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2 };
});

for (const size of ["narrow", "desktop"]) {
  test(`tabbing forward and back at ${size} width never hides the focused control`, async () => {
    const { page, context } = await app.as("alice", { viewport: SIZES[size] });
    for (const path of [app.scope("northwind"), app.scope("northwind", "accounts"), `${app.scope("northwind", "posts")}/${app.ids.posts.northwind2}`]) {
      await open(page, path);
      const problems = [];
      const stops = new Set();
      const ended = {};
      for (const key of ["Tab", "Shift+Tab"]) {
        for (let index = 0; index < 220; index += 1) {
          await page.keyboard.press(key);
          const focus = await focused(page);
          if (!focus) { ended[key] = true; break; }
          stops.add(focus.id);
          if (!focus.visible || !focus.ring) problems.push(`${key} ${focus.name} visible=${focus.visible} ring=${focus.ring}`);
        }
      }
      // Both directions leave the page, so nothing traps the focus, and every control was a separate stop.
      assert.deepEqual(ended, { Tab: true, "Shift+Tab": true }, path);
      assert.ok(stops.size > 15, `${path}: only ${stops.size} stops`);
      assert.deepEqual(problems, [], path);
    }
    await context.close();
  });
}

test("filters, a disclosure and a refused form work without a pointer", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind"));
  const filters = page.getByRole("form", { name: "Filters" });
  await filters.getByLabel("Range").focus();
  await page.keyboard.type("Last 90");
  // A choice made with the keyboard applies after a pause, and the focus comes back to the same list.
  await page.waitForURL(/range=90/);
  await ready(page);
  await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "range");
  await page.keyboard.press("Tab");
  await page.keyboard.type("@northwind_l");
  await page.waitForURL(/range=90&accountId=[0-9a-f]/);
  await ready(page);
  await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "accountId");
  assert.match(await content(page), /1 account needs attention/);
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.corrected}`);
  await page.getByText("All readings as a table").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert.match((await focused(page)).name, /^Stored readings/);
  // A time before publication is refused; the reason is shown and announced, and the typed values stay.
  await page.getByLabel(/^Read at/).fill("2026-01-02T03:04");
  await page.getByLabel("Likes", { exact: true }).fill("5");
  await page.keyboard.press("Enter");
  await page.locator("#content").getByText(/^The reading time is before the post was published/).waitFor();
  assert.match(await page.locator("#announce").textContent(), /^The reading time is before the post was published/);
  assert.equal(await page.getByLabel("Likes", { exact: true }).inputValue(), "5");
  await axe(page, "refused form");
  await context.close();
});

test("loading is announced, and nothing moves under reduced motion or once loaded", async () => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const { page, context } = await app.as("alice", { reducedMotion });
    await slow(1500);
    try {
      await page.goto(app.scope("northwind"), { waitUntil: "commit" });
      const skeleton = page.locator("main .skeleton").first();
      await skeleton.waitFor();
      assert.equal(await page.locator("main").getByRole("status").textContent(), "Loading this workspace");
      assert.equal(await skeleton.evaluate((element) => getComputedStyle(element).animationName), reducedMotion === "reduce" ? "none" : "pulse");
      await ready(page);
      const moving = await page.evaluate(() => [...document.querySelectorAll("*")].filter((element) => {
        const style = getComputedStyle(element);
        return style.animationName !== "none" || style.transitionDuration.split(",").some((time) => Number.parseFloat(time) > 0);
      }).length);
      assert.equal(moving, 0);
    } finally { await slow(0); }
    await context.close();
  }
});

for (const colorScheme of ["light", "dark"]) test(`forced ${colorScheme} colours keep the comparison marks and the chart line visible`, async () => {
  const { page, context } = await app.as("alice", { forcedColors: "active", colorScheme });
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.northwind2}`);
  const colours = await page.locator(".strip").first().evaluate((strip) => [...["i", "em"].map((name) => getComputedStyle(strip.querySelector(name)).backgroundColor), getComputedStyle(document.querySelector(".card")).backgroundColor]);
  assert.equal(new Set(colours).size, 3, colours.join(" "));
  const contrast = await page.locator(".chart .series").first().evaluate((line) => {
    const light = (colour) => { const [r, g, b] = colour.match(/\d+/g).map((part) => Number(part) / 255).map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [low, high] = [light(getComputedStyle(line).stroke), light(getComputedStyle(line.closest(".card")).backgroundColor)].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
  });
  assert.ok(contrast >= 3, `line contrast ${contrast}`);
  await shot(page, `forced-colours-${colorScheme}`);
  await context.close();
});

test("after a confirmed action the focus stays on the page", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "accounts"));
  // Refused: the button that asked has the focus again.
  await page.route("**/disconnect", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "SERVICE_UNAVAILABLE" }) }));
  await page.getByRole("button", { name: "Disconnect: @northwind_beta" }).click();
  await page.keyboard.press("Enter");
  await page.locator("#content").getByText("The service did not answer. Wait a moment").waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Disconnect: @northwind_beta");
  await page.unroute("**/disconnect");
  // Done: the button is gone with the connection, and the focus moves to the page content.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.getByRole("region", { name: "@northwind_beta", exact: true }).locator(".badge", { hasText: "Disconnected" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "content");
  await context.close();
});

// Last: it stops the API.
test("when the service stops answering, pages say so and show no figures", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "accounts"));
  await app.stopApi();
  await page.getByRole("button", { name: "Refresh now: @northwind", exact: true }).click();
  await page.locator("#content").getByText("The service did not answer. Wait a moment").waitFor();
  for (const section of ["overview", "posts", "audience", "accounts", "analyst", "settings"]) {
    await open(page, app.scope("northwind", section));
    const text = await page.locator("main").innerText();
    assert.match(text, /The service did not answer/, section);
    assert.doesNotMatch(text, /\d{2,}|No accounts|Sign in/, section);
  }
  await axe(page, "service unavailable");
  await noSidewaysScroll(page, "service unavailable");
  await shot(page, "unavailable-desktop-light");
  await context.close();
});
