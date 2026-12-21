import assert from "node:assert/strict";
import test from "node:test";
import { axe, content, launch, open, ready, shot } from "./helpers.mjs";

let app, page, context;
test.before(async () => { app = await launch("irl_fixture_analytics"); ({ page, context } = await app.as("alice")); });
test.after(async () => { await context?.close(); await app?.close(); });
const post = (key, query = "") => `${app.scope("northwind", "posts")}/${app.ids.posts[key]}${query}`;
const only = (section, key, range) => `${app.scope("northwind", section)}?range=${range}&accountId=${app.ids.accounts[key]}`;
/** The API's own answer, read with the same session: screens are compared with it, not with themselves. */
const api = async (path) => (await context.request.get(`/api/v1${path}`)).json();
const grouped = (value) => value.replace(/\B(?=(\d{3})+$)/g, ",");

test("the overview shows the API's totals for the chosen account and range, and keeps the choice", async () => {
  await open(page, app.scope("northwind"));
  await page.getByLabel("Range").selectOption("30");
  await page.getByRole("form", { name: "Filters" }).getByLabel("Account").selectOption({ label: "@northwind" });
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/range=30&accountId=/);
  await ready(page);
  const to = new Date();
  const facts = await api(`/scopes/${app.ids.scopes.northwind}/overview?from=${new Date(to - 30 * 86_400_000).toISOString()}&to=${to.toISOString()}&accountId=${app.ids.accounts.northwind}`);
  const text = await content(page);
  for (const metric of facts.lifetime[0].metrics) assert.ok(text.includes(grouped(metric.total)), `${metric.metric} ${metric.total}`);
  for (const metric of facts.windowChange[0].metrics) assert.ok(text.includes(`+${grouped(metric.netChange)}`), `${metric.metric} change`);
  assert.equal(await page.getByRole("group", { name: /^Followers:/ }).count(), 1);
  assert.doesNotMatch(text, /@field_notes[,:]|need attention|launch-teaser/);
  await page.reload();
  await ready(page);
  assert.equal(await page.getByLabel("Range").inputValue(), "30");
  await page.getByLabel("Range").selectOption("custom");
  await page.getByLabel("From (UTC)").fill("2020-01-01");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.getByText("A range covers at most 366 days").waitFor();
});

test("a chart reads real observation times by pointer and keyboard, and a gap is not a zero", async () => {
  await open(page, post("gap", "?metric=likes"));
  const stored = (await api(`/scopes/${app.ids.scopes.northwind}/posts/${app.ids.posts.gap}/observations`)).items;
  const chart = page.getByRole("group", { name: /^Likes: 23 observations/ });
  await chart.focus();
  const read = [];
  for (const item of stored) {
    await page.keyboard.press("ArrowRight");
    const tip = await page.locator(".chart-tip").innerText();
    const at = new Date(item.observedAt);
    assert.ok(tip.includes(`${at.getUTCDate()} `) && tip.includes(`${at.toISOString().slice(11, 16)} UTC`), tip);
    read.push(tip.split("\n")[0]);
  }
  assert.deepEqual(read, stored.map((item) => item.metrics.likes.value ?? "No value"));
  assert.equal(read[8], "No value");
  assert.match(await chart.locator("xpath=..").getByRole("status").innerText(), /^190 at .* UTC/);
  // The failed read and the eight-hour pause each open the line; a tick marks the failed read, not a point at zero.
  assert.equal(await chart.locator("polyline").count(), 3);
  assert.equal(await chart.locator("circle").count(), 22);
  assert.equal(await chart.locator("line.event").count(), 1);
  assert.match(await chart.locator("xpath=..").innerText(), /1 collection gap, left open/);
  // Distances follow time: the 12 h to 20 h pause is eight times the 1 h to 2 h step.
  const xs = await chart.locator("circle").evaluateAll((dots) => dots.map((dot) => Number(dot.getAttribute("cx"))));
  assert.ok(Math.abs((xs[11] - xs[10]) / (xs[1] - xs[0]) - 8) < 0.01, xs.join(" "));
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width - 16, box.y + 60);
  assert.match(await page.locator(".chart-tip").innerText(), /^190/);
  await shot(page, "chart-tooltip");
  await page.keyboard.press("Escape");
});

test("cold start, approximate, corrected, zero, undated and unobserved posts say what is known", async () => {
  await open(page, post("cold"));
  let text = await content(page);
  assert.match(text, /One exact value/);
  assert.match(text, /Not measurable\s+fewer than two exact observations/);
  assert.match(text, /One observation gives a count, not a rate/);

  await open(page, post("approximate"));
  const chart = page.getByRole("group", { name: /^Likes: 3 observations/ });
  await chart.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.match(await page.locator(".chart-tip").innerText(), /About 1\.2K[\s\S]*Approximate, so it is not plotted/);
  assert.equal(await chart.locator("polyline").count(), 0);

  await open(page, post("corrected"));
  const fixed = page.getByRole("group", { name: /^Likes: 3 observations/ });
  await fixed.focus();
  for (let index = 0; index < 2; index += 1) await page.keyboard.press("ArrowRight");
  assert.match(await page.locator(".chart-tip").innerText(), /^205[\s\S]*Corrected .* it was 2,050/);
  await page.getByText("All observations as a table").click();
  assert.match(await page.getByRole("region", { name: "Stored observations" }).innerText(), /205\s*was 2,050/);

  await open(page, post("zero", "?metric=impressions"));
  text = await content(page);
  assert.match(text, /Impressions\s+0\s+Observed/);
  assert.match(text, /Engagement rate\s+Unavailable\s+impressions are 0/);

  await open(page, post("unobserved"));
  assert.match(await content(page), /no value is assumed, not even 0/);
  assert.equal(await page.locator(".chart").count(), 0);

  await open(page, post("undated"));
  assert.match(await content(page), /publication time missing/);
  await open(page, app.scope("northwind", "posts"));
  assert.match(await content(page), /Posts without a publication time[\s\S]*no-date-recorded/);
});

test("the comparison states its size, median and rank, and none of it is a score", async () => {
  await open(page, post("northwind2"));
  const facts = (await api(`/scopes/${app.ids.scopes.northwind}/posts/${app.ids.posts.northwind2}/analytics`)).metrics.likes.cohort;
  const text = await content(page);
  assert.ok(text.includes(`${facts.relativeMultiplier.toFixed(2)}× the typical earlier post`));
  assert.ok(text.includes(`Median of ${facts.cohortSize}: ${facts.baseline}`));
  assert.equal(await page.locator(".strip").first().locator("i").count(), facts.cohortSize);
  assert.match(text, /not a score or a forecast/);
  await open(page, only("posts", "fieldNotes", 30));
  assert.match(await content(page), /Not enough history\s*\d of 10 earlier posts/);
});

test("the post list pages without repeats at one read time", async () => {
  await open(page, only("posts", "northwind", 90));
  const names = async () => page.locator(".post-link").allInnerTexts();
  const first = await names();
  const link = page.getByRole("link", { name: "Older posts" });
  const second = new URL(await link.getAttribute("href"), page.url()).searchParams.get("pin");
  // A post added now, published inside page one's span, must not push a row onto page two.
  const added = await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts.northwind}/posts`, { headers: { origin: app.base }, data: { dedupKey: "added-between-pages", publishedAt: new Date(Date.now() - 60 * 86_400_000).toISOString() } });
  assert.equal(added.status(), 201);
  await page.getByRole("link", { name: "Older posts" }).click();
  await page.waitForURL(/pin=/);
  await ready(page);
  const older = await names();
  assert.ok(second && page.url().includes(encodeURIComponent(second)));
  assert.ok(!older.includes("added-between-pages"));
  assert.equal(first.length, 20);
  assert.ok(older.length > 0);
  assert.equal(new Set([...first, ...older]).size, first.length + older.length);
});

test("stale and disconnected accounts keep their history and show its age", async () => {
  await open(page, app.scope("northwind"));
  const text = await content(page);
  assert.match(text, /3 accounts need attention/);
  assert.match(text, /@northwind_press: reconnect required/);
  assert.match(text, /@northwind_labs: on hold\. Newest post counts: \d/);
  await open(page, only("audience", "labs", 30));
  assert.match(await content(page), /On hold[\s\S]*Newest follower count: \d+ \w+ \d{4}[\s\S]*Followers over time/);
  await open(page, only("posts", "archive", 30));
  assert.equal(await page.locator(".post-link").count(), 1);
});

test("the audience page breaks the line where nothing was observed and invents no demographics", async () => {
  await open(page, only("audience", "northwind", 90));
  const chart = page.getByRole("group", { name: /^Followers: 165 observations/ });
  // Three days without a run, and one failed run, split the line in three.
  assert.equal(await chart.locator("polyline").count(), 3);
  assert.match(await content(page), /Age, gender, location and unique reach are not collected/);
  await axe(page, "audience");
  await open(page, only("audience", "fieldNotes", 30));
  assert.match(await content(page), /No count[\s\S]*Follower counts come from a connected source/);
});
