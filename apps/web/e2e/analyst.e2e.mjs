import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, ready, scopeLabel, shot } from "./helpers.mjs";

// P07.S03.T01: asking for, following, reading and retrying a report. The model is a fixture; no provider is called.
let app;
test.before(async () => { app = await launch("irl_fixture_analyst"); });
test.after(() => app?.close());
const fixture = (path, method = "POST") => fetch(`${app.api}/fixture/${path}`, { method }).then((response) => response.json());
const run = (mode = "ok") => fixture(`reports?mode=${mode}`);
const calls = async () => (await fixture("reports/calls", "GET")).count;
const card = (page, name) => page.locator("section.card", { has: page.getByRole("heading", { name, exact: true }) });
const progress = (page) => card(page, "In progress and failed");
const stored = (page) => card(page, "Stored reports");
const askPost = (page) => page.getByRole("button", { name: "Request post report" }).click();
const queued = (page) => progress(page).getByText("Queued", { exact: true }).first().waitFor();
const analyst = (scope, post) => `${app.scope(scope, "analyst")}?postId=${app.ids.posts[post]}`;
async function openReport(page, name) {
  await stored(page).getByRole("link", { name }).first().click();
  await page.waitForURL(/\/analyst\/[0-9a-f-]{36}$/);
  await ready(page);
}

test("a member asks from a post, sees it queued and written, and reads each claim beside its evidence", async () => {
  const { page, context } = await app.as("cleo");
  const elsewhere = [];
  page.on("request", (request) => { if (!request.url().startsWith(app.base)) elsewhere.push(request.url()); });
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.corrected}`);
  await page.getByRole("link", { name: "Ask AI Analyst" }).click();
  await page.waitForURL(/analyst\?postId=/);
  await ready(page);
  assert.equal(await page.locator("#post select").inputValue(), app.ids.posts.corrected);
  assert.equal(await page.locator("#post select option:checked").innerText(), "press-quote, @field_notes");
  assert.match(await content(page), /Everyone in this workspace can read the reports/);
  const before = await calls();
  await askPost(page);
  await page.locator(".form-good").getByText("Report requested. It appears below when it is ready.").waitFor();
  await queued(page);
  assert.match(await progress(page).innerText(), /Post report: press-quote[\s\S]*by you/);
  // A second person asking for the same thing joins it.
  const alice = await app.as("alice");
  await open(alice.page, analyst("northwind", "corrected"));
  await askPost(alice.page);
  await alice.page.locator(".form-good").getByText("already being written").waitFor();
  assert.match(await progress(alice.page).innerText(), /by someone in this workspace/);
  await run("hold");
  await progress(page).getByText("Being written").waitFor();
  await fixture("reports/release");
  // The page follows by itself.
  await openReport(page, /Post report: press-quote/);
  assert.equal(await calls(), before + 1);
  const text = await content(page);
  assert.match(text, /Impressions are stored here\.\s+Impressions:\s+9,100/);
  assert.match(text, /Counts last observed[\s\S]*Text written[\s\S]*Claude \(fixture-model\)/);
  assert.match(text, /No newer data is stored/);
  assert.match(text, /Guesses written by the model/);
  assert.match(text, /These counts show what happened, not why\./);
  const link = page.getByRole("link", { name: "Impressions: 9,100", exact: true }).first();
  const target = page.locator(`[id="${(await link.getAttribute("href")).slice(1)}"]`);
  await link.click();
  assert.match(await target.innerText(), /Impressions\s+9,100/);
  assert.ok(await target.evaluate((element) => element.matches(":target")));
  // Everyone in the workspace reads the same stored report, and asking again reuses it.
  await open(alice.page, analyst("northwind", "corrected"));
  await askPost(alice.page);
  await alice.page.locator(".form-good").getByText("already stored below").waitFor();
  assert.equal(await stored(alice.page).getByRole("link", { name: /press-quote/ }).count(), 1);
  assert.equal(await calls(), before + 1);
  const address = page.url().split("#")[0];
  for (const size of Object.keys(SIZES)) for (const colorScheme of ["light", "dark"]) {
    await page.setViewportSize(SIZES[size]);
    await page.emulateMedia({ colorScheme });
    for (const [name, path] of [["report", address], ["analyst", app.scope("northwind", "analyst")]]) {
      await open(page, path);
      await noSidewaysScroll(page, `${name} ${size}`);
      await axe(page, `${name} ${size} ${colorScheme}`);
      await shot(page, `${name}-${size}-${colorScheme}`);
    }
  }
  assert.deepEqual(elsewhere, []);
  await alice.context.close();
  await context.close();
});

test("an account period is asked for from the overview, and new counts mark the text as older", async () => {
  const { page, context } = await app.as("alice");
  await open(page, `${app.scope("northwind")}?range=30&accountId=${app.ids.accounts.fieldNotes}`);
  await page.getByRole("link", { name: "Ask AI Analyst" }).click();
  await page.waitForURL(/\/analyst\?/);
  await ready(page);
  assert.equal(await page.locator("#period select").inputValue(), app.ids.accounts.fieldNotes);
  await page.getByRole("button", { name: "Request account report" }).click();
  await queued(page);
  await run();
  await openReport(page, /Account report: field_notes/);
  assert.match(await content(page), /lifetime total of posts published in the period/);
  assert.match(await content(page), /Totals add up each post's lifetime count/);
  const address = page.url();
  const response = await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/posts/${app.ids.posts.cold}/observations`, { headers: { origin: app.base }, data: { observedAt: new Date(Date.now() - 60_000).toISOString(), observationKey: "newer", likes: "21" } });
  assert.ok(response.ok());
  await open(page, address);
  assert.match(await content(page), /The account's data has changed since/);
  await page.getByRole("link", { name: "Request it again" }).click();
  await page.waitForURL(/\/analyst\?range=custom/);
  await context.close();
});

test("a failed report says why, stores nothing, and can be tried again", async () => {
  const { page, context } = await app.as("alice");
  await open(page, analyst("northwind", "approximate"));
  const again = () => progress(page).getByRole("button", { name: /^Try again: Post report: behind-the-scenes/ }).first().click();
  await askPost(page);
  await queued(page);
  await run("number");
  await progress(page).getByText(/wrote its own numbers, so nothing was stored\. The call counts against the AI limit/).waitFor();
  await page.waitForFunction(() => /0 reports in progress, \d+ failed/.test(document.getElementById("announce").textContent));
  // The main button asks anew too, without editing the form or reloading the page.
  await askPost(page);
  await queued(page);
  assert.equal(await progress(page).getByRole("listitem").count(), 1, "a retry replaces the failure it retries");
  await run("lost");
  await progress(page).getByText(/may have been charged, so it was not sent again/).waitFor();
  assert.equal(await stored(page).getByRole("link", { name: /behind-the-scenes/ }).count(), 0);
  await axe(page, "analyst with failures");
  await shot(page, "analyst-failed");
  await again();
  await queued(page);
  await run();
  await stored(page).getByRole("link", { name: /behind-the-scenes/ }).waitFor();
  await context.close();
});

test("switching scope while a report waits shows nothing of it, and it finishes in its own scope", async () => {
  const { page, context } = await app.as("alice");
  await open(page, analyst("northwind", "zero"));
  await askPost(page);
  await queued(page);
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("link", { name: /Harbor Labs/ }).click();
  await page.waitForURL((url) => url.pathname.includes(app.ids.scopes.harbor));
  await open(page, app.scope("harbor", "analyst"));
  await run();
  await page.waitForTimeout(3500);
  assert.equal(await scopeLabel(page), "Harbor Labs");
  assert.doesNotMatch(await page.locator("body").innerText(), /quiet-thread/);
  await open(page, app.scope("northwind", "analyst"));
  await stored(page).getByRole("link", { name: /quiet-thread/ }).waitFor();
  await context.close();
});

test("collected data and missing counts are explained before asking, and a workspace without a limit says why nothing can be asked", async () => {
  const { page, context } = await app.as("alice");
  const before = await calls();
  for (const [post, reason] of [["northwind2", /belongs to an account that holds data collected from the platform, which may not be sent to a model/], ["unobserved", /has no exact count to explain yet/]]) {
    await open(page, analyst("northwind", post));
    await page.locator("#post .notice").getByText(reason).waitFor();
    assert.equal(await page.locator("#post select").inputValue(), "", "it is not offered as the choice");
  }
  // Only posts that can be explained can be chosen; the others are listed with the reason.
  const options = await page.locator("#post option").evaluateAll((items) => items.map((item) => ({ text: item.textContent, disabled: item.disabled, group: item.parentElement.label ?? null })));
  assert.deepEqual(options.find((item) => /nothing-observed-yet/.test(item.text)), { text: "nothing-observed-yet, @field_notes", disabled: true, group: "No exact count yet" });
  assert.ok(options.some((item) => /quiet-thread/.test(item.text) && !item.disabled));
  assert.equal(options.some((item) => /Post 1\d+/.test(item.text)), false, "posts of collected accounts are not listed");
  assert.deepEqual(await page.locator("#period option").allInnerTexts(), ["@field_notes"]);
  await page.locator("#period").getByText("accounts are not offered").click();
  assert.match(await page.locator("#period").innerText(), /@northwind holds data collected from the platform/);
  // The server still refuses a request made around the page.
  const refused = await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/reports`, { headers: { origin: app.base }, data: { postId: app.ids.posts.northwind2, requestIdentity: "around-the-page" } });
  assert.equal((await refused.json()).code, "AI_POLICY_BLOCKED");
  await open(page, app.scope("harbor", "analyst"));
  assert.match(await content(page), /AI reports are off for this scope[\s\S]*has not set a usage limit above 0/);
  assert.equal(await page.getByRole("button", { name: /Request/ }).count(), 0);
  await shot(page, "analyst-off");
  assert.equal(await calls(), before, "nothing was sent");
  await context.close();
});

test("a Personal report is private to its owner", async () => {
  const cleo = await app.as("cleo");
  await open(cleo.page, analyst("cleoPersonal", "cleoPrivate"));
  assert.match(await content(cleo.page), /Only you can read these reports/);
  await askPost(cleo.page);
  await queued(cleo.page);
  await run();
  await openReport(cleo.page, /Post report: cleo-private-draft/);
  const path = new URL(cleo.page.url()).pathname;
  const alice = await app.as("alice");
  for (const address of [path, path.replace(app.ids.scopes.cleoPersonal, app.ids.scopes.northwind)]) {
    await open(alice.page, address);
    assert.match(await content(alice.page), /Not available/);
    assert.doesNotMatch(await alice.page.locator("body").innerText(), /cleo-private/);
  }
  await alice.context.close();
  await cleo.context.close();
});
