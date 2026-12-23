import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, ready, shot } from "./helpers.mjs";

// Decision 0029: printing a report, deleting one, and whether another one fits. The model is a fixture.
let app;
test.before(async () => { app = await launch("irl_fixture_report_handling"); });
test.after(() => app?.close());
const fixture = (path, method = "POST") => fetch(`${app.api}/fixture/${path}`, { method }).then((response) => response.json());
const calls = async () => (await fixture("reports/calls", "GET")).count;
const limit = (requests, active = 5) => fixture(`ai-limit?requests=${requests}&active=${active}`);
const card = (page, name) => page.locator("section.card", { has: page.getByRole("heading", { name, exact: true }) });
const stored = (page) => card(page, "Stored reports");
const allowance = (page) => page.locator("p.row", { hasText: "AI allowance" });
const button = (page) => page.getByRole("button", { name: "Delete report", exact: true });
async function ask(page, scope, post) {
  await open(page, `${app.scope(scope, "analyst")}?postId=${app.ids.posts[post]}`);
  await page.getByRole("button", { name: "Request post report" }).click();
  await page.locator(".form-good").waitFor();
}
/** Asks for a post report, has it written, and opens it. */
async function written(page, scope, post, name) {
  await ask(page, scope, post);
  await fixture("reports?mode=ok");
  await open(page, app.scope(scope, "analyst"));
  await stored(page).getByRole("link", { name }).first().click();
  await page.waitForURL(/\/analyst\/[0-9a-f-]{36}$/);
  await ready(page);
  return page.url();
}
/** Text that is really on the paper, and every colour used for it. */
const paper = (page) => page.evaluate(() => {
  const colours = new Set(), grounds = new Set();
  for (const element of document.querySelectorAll("body, body *")) {
    if (!element.checkVisibility() || element.closest(".sr-only")) continue;
    const style = getComputedStyle(element);
    grounds.add(style.backgroundColor);
    if ([...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim())) colours.add(style.color);
  }
  return { colours: [...colours], grounds: [...grounds] };
});
const DARK_INK = ["rgb(0, 0, 0)", "rgb(51, 51, 51)"];
async function blackOnWhite(page, name) {
  const { colours, grounds } = await paper(page);
  assert.ok(colours.length > 0);
  for (const colour of colours) assert.ok(DARK_INK.includes(colour), `${name}: text in ${colour}`);
  for (const ground of grounds) assert.ok(["rgba(0, 0, 0, 0)", "rgb(255, 255, 255)"].includes(ground), `${name}: a ground in ${ground}`);
}

test("a report prints as black text on white with its evidence and writer, and without anything to press", async () => {
  const { page, context } = await app.as("alice", { colorScheme: "dark" });
  await written(page, "northwind", "corrected", /press-quote/);
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains("dark")));
  await page.evaluate(() => { window.printed = 0; window.print = () => { window.printed += 1; }; });
  const print = page.getByRole("button", { name: "Print or save as PDF" });
  assert.ok((await print.boundingBox()).height >= 44);
  await print.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.printed), 1);

  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  for (const size of [{ width: 718, height: 1000 }, SIZES.desktop]) {
    await page.setViewportSize(size);
    for (const selector of ["nav", ".side-slot", ".topbar", ".tabbar", ".btn", "form"]) assert.equal(await page.locator(`${selector}:visible`).count(), 0, `${selector} is on the paper`);
    const text = await page.locator("main").innerText();
    assert.match(text, /Post report: press-quote/);
    assert.match(text, /Written by\s+Claude \(fixture-model\)/);
    assert.match(text, /Impressions are stored here\.\s+Impressions:\s+9,100/);
    assert.match(text, /What this data cannot show[\s\S]*Evidence[\s\S]*Impressions\s+9,100/);
    assert.match(text, /How this report was made\s+Data included up to/, "the closed section is open on paper");
    assert.doesNotMatch(text, /Delete|All reports|Print or save/);
    await blackOnWhite(page, "report");
    await noSidewaysScroll(page, `printed report ${size.width}`);
  }
  // Nothing that belongs together is cut, and a table repeats its head on each sheet.
  for (const selector of [".claim", ".table tr", ".notice"]) assert.ok(await page.locator(selector).evaluateAll((items) => items.length > 0 && items.every((item) => getComputedStyle(item).breakInside === "avoid")), selector);
  assert.equal(await page.locator(".table thead").first().evaluate((head) => getComputedStyle(head).display), "table-header-group");
  await page.setViewportSize({ width: 718, height: 1000 });
  await shot(page, "report-print");
  const pdf = await page.pdf({ format: "A4", ...(process.env.IRL_E2E_SHOTS ? (mkdirSync(process.env.IRL_E2E_SHOTS, { recursive: true }), { path: join(process.env.IRL_E2E_SHOTS, "report.pdf") }) : {}) });
  assert.ok(pdf.length > 5000);
  await context.close();
});

test("a post page and the overview print readably too", async () => {
  const { page, context } = await app.as("alice", { colorScheme: "dark" });
  for (const [name, path, expected] of [["post", `${app.scope("northwind", "posts")}/${app.ids.posts.corrected}`, /press-quote[\s\S]*Likes\s+260/], ["overview", `${app.scope("northwind")}?range=30`, /Overview[\s\S]*Change during the range[\s\S]*Recent posts/]]) {
    await page.emulateMedia({ media: "screen", colorScheme: "dark" });
    await page.setViewportSize({ width: 718, height: 1000 });
    await open(page, path);
    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    assert.match(await page.locator("main").innerText(), expected, name);
    for (const selector of ["nav", ".btn", "main form:not(.filters)"]) assert.equal(await page.locator(`${selector}:visible`).count(), 0, `${name}: ${selector}`);
    assert.doesNotMatch(await page.locator("main").innerText(), /Add a reading|Remove this post/, name);
    await noSidewaysScroll(page, `printed ${name}`);
    await shot(page, `${name}-print`);
  }
  await context.close();
});

test("the page the server sends has the report but no print button, so nothing dead is shown without scripts", async () => {
  const { page, context } = await app.as("alice");
  const address = await written(page, "northwind", "corrected", /press-quote/);
  const plain = await app.browser.newContext({ baseURL: app.base, javaScriptEnabled: false, storageState: await context.storageState() });
  const still = await plain.newPage();
  const html = await (await still.goto(address)).text();
  assert.match(html, /What was measured/);
  assert.doesNotMatch(html, /Print or save as PDF/);
  assert.equal(await still.getByRole("button", { name: "Print or save as PDF" }).count(), 0);
  await plain.close();
  await context.close();
});

test("the person who asked deletes a report by keyboard, and may ask the same question again", async () => {
  const { page, context } = await app.as("cleo", { viewport: SIZES.narrow });
  const address = await written(page, "northwind", "zero", /quiet-thread/);
  const before = await calls();
  // Another member may read it, but is not offered to delete it.
  const dana = await app.as("dana");
  await open(dana.page, address);
  assert.match(await content(dana.page), /What was measured/);
  assert.equal(await button(dana.page).count(), 0);
  const refused = await dana.context.request.post(`/api/v1${new URL(address).pathname.replace("/analyst/", "/reports/")}/delete`, { headers: { origin: app.base }, data: {} });
  assert.deepEqual([refused.status(), (await refused.json()).code], [403, "INSUFFICIENT_ROLE"]);

  await button(page).focus();
  await page.keyboard.press("Enter");
  const yes = page.getByRole("button", { name: "Yes, delete report" }), group = page.getByRole("group", { name: "Confirm" });
  assert.match(await group.innerText(), /removed for everyone who can read it\. This cannot be undone\.[\s\S]*still counts against the AI limit/);
  assert.ok(await yes.evaluate((element) => element === document.activeElement));
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
    for (const item of await group.getByRole("button").all()) assert.ok((await item.boundingBox()).height >= 44);
    await noSidewaysScroll(page, "delete question");
    await axe(page, `delete question ${colorScheme}`);
    if (process.env.IRL_E2E_SHOTS) { mkdirSync(process.env.IRL_E2E_SHOTS, { recursive: true }); await yes.scrollIntoViewIfNeeded(); await page.screenshot({ path: join(process.env.IRL_E2E_SHOTS, `report-delete-question-390-${colorScheme}.png`) }); }
  }
  // Cancel keeps the report and gives the focus back.
  await page.getByRole("button", { name: "Cancel" }).click();
  assert.ok(await button(page).evaluate((element) => element === document.activeElement));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/analyst\?deleted=1$/);
  await ready(page);
  const told = page.getByText("The report was deleted");
  await told.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains("told"));
  assert.equal(await page.getByRole("link", { name: /quiet-thread/ }).count(), 0);
  await axe(page, "after a deletion");
  await shot(page, "analyst-after-deletion-390");
  await open(dana.page, address);
  assert.match(await content(dana.page), /Not available/);
  await dana.context.close();

  await ask(page, "northwind", "zero");
  assert.match(await page.locator(".form-good").innerText(), /Report requested/);
  await fixture("reports?mode=ok");
  await stored(page).getByRole("link", { name: /quiet-thread/ }).waitFor();
  assert.equal(await calls(), before + 1);
  await context.close();
});

test("a report deleted in one tab is no error in another, and a report being written is not disturbed", async () => {
  const { page, context } = await app.as("alice");
  const address = await written(page, "northwind", "cold", /launch-teaser/);
  await ask(page, "northwind", "approximate");
  await fixture("reports?mode=hold");
  await open(page, address);
  const second = await context.newPage();
  await open(second, address);
  for (const tab of [page, second]) {
    await button(tab).click();
    await tab.getByRole("button", { name: "Yes, delete report" }).click();
    await tab.waitForURL(/deleted=1$/);
    await ready(tab);
  }
  assert.match(await card(page, "In progress and failed").innerText(), /behind-the-scenes[\s\S]*Being written/);
  await fixture("reports/release");
  await stored(page).getByRole("link", { name: /behind-the-scenes/ }).waitFor();
  await context.close();
});

test("everybody sees whether another report fits, without an amount, and a deletion gives no room back", async () => {
  const { page, context } = await app.as("cleo", { viewport: SIZES.narrow });
  const analyst = app.scope("northwind", "analyst");
  try {
    await open(page, analyst);
    assert.match(await allowance(page).innerText(), /AI allowance\s+Room for another report/);
    await axe(page, "allowance");
    await noSidewaysScroll(page, "allowance");
    await shot(page, "analyst-allowance-390");
    // Its report was deleted above, so this is a new request.
    await ask(page, "northwind", "cold");
    await limit(100, 1);
    await open(page, analyst);
    assert.match(await allowance(page).innerText(), /Room, but wait for a report to finish/);
    await fixture("reports?mode=ok");
    await limit(1);
    await open(page, analyst);
    const reached = await allowance(page).innerText();
    assert.match(reached, /Limit reached/);
    assert.doesNotMatch(reached, /\d|\$/);
    await axe(page, "limit reached");
    await shot(page, "analyst-limit-reached-390");
    await stored(page).getByRole("link", { name: /launch-teaser/ }).click();
    await page.waitForURL(/\/analyst\/[0-9a-f-]{36}$/);
    await ready(page);
    await button(page).click();
    await page.getByRole("button", { name: "Yes, delete report" }).click();
    await page.waitForURL(/deleted=1$/);
    await ready(page);
    assert.match(await allowance(page).innerText(), /Limit reached/);
  } finally { await limit(100); }
  // A scope without a limit says so in its own words and shows no state.
  const alice = await app.as("alice");
  await open(alice.page, app.scope("harbor", "analyst"));
  assert.equal(await allowance(alice.page).count(), 0);
  await alice.context.close();
  await context.close();
});
