import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, ready, shot } from "./helpers.mjs";

let app, page, context;
test.before(async () => { app = await launch("irl_fixture_analytics"); ({ page, context } = await app.as("alice")); });
test.after(async () => { await context?.close(); await app?.close(); });
const post = (key, query = "") => `${app.scope("northwind", "posts")}/${app.ids.posts[key]}${query}`;
const only = (section, key, range) => `${app.scope("northwind", section)}?range=${range}&accountId=${app.ids.accounts[key]}`;
/** The API's own answer, read with the same session: screens are compared with it, not with themselves. */
const api = async (path) => (await context.request.get(`/api/v1${path}`)).json();
const grouped = (value) => value.replace(/\B(?=(\d{3})+$)/g, ",");

test("a choice applies at once, stays in the address, and the overview shows the API's figures", async () => {
  await open(page, app.scope("northwind"));
  await page.getByRole("button", { name: "Apply", includeHidden: true }).waitFor({ state: "hidden" });
  await page.getByLabel("Range").selectOption("30");
  await page.waitForURL(/range=30/);
  await ready(page);
  await page.getByRole("form", { name: "Filters" }).getByLabel("Account").selectOption({ label: "@northwind" });
  await page.waitForURL(/range=30&accountId=[0-9a-f]/);
  await ready(page);
  const to = new Date();
  const facts = await api(`/scopes/${app.ids.scopes.northwind}/overview?from=${new Date(to - 30 * 86_400_000).toISOString()}&to=${to.toISOString()}&accountId=${app.ids.accounts.northwind}`);
  const text = await content(page);
  for (const metric of facts.lifetime[0].metrics) assert.ok(text.includes(grouped(metric.total)), `${metric.metric} ${metric.total}`);
  for (const metric of facts.windowChange[0].metrics) assert.ok(text.includes(`+${grouped(metric.netChange)}`), `${metric.metric} change`);
  for (const metric of facts.growthSinceFirst[0].metrics) assert.ok(text.includes(`+${grouped(metric.netChange)}`), `${metric.metric} since first reading`);
  // The first thing on the page is what grew; the totals come after it.
  assert.ok(text.indexOf("Change over the range") < text.indexOf("Top posts") && text.indexOf("Top posts") < text.indexOf("Posts published in the range"));
  assert.equal(await page.getByRole("slider", { name: /^Followers:/ }).count(), 1);
  assert.doesNotMatch(text, /@field_notes[,:]|need attention|launch-teaser/);
  await page.reload();
  await ready(page);
  assert.equal(await page.getByLabel("Range").inputValue(), "30");
  // "Choose dates" opens the dates first; a finished date applies.
  await page.getByLabel("Range").selectOption("custom");
  await page.getByLabel("From (UTC)").fill("2020-01-01");
  await page.getByLabel("From (UTC)").blur();
  await page.getByText("A range covers at most 366 days").waitFor();
});

test("filters work without JavaScript, with a button", async () => {
  const plain = await app.browser.newContext({ baseURL: app.base, javaScriptEnabled: false });
  // The same person in a browser that never ran a script.
  await plain.addCookies((await context.cookies()).filter((cookie) => cookie.name !== "irl_js"));
  const still = await plain.newPage();
  await still.goto(app.scope("northwind", "posts"));
  assert.equal(await still.locator(".skeleton").first().isVisible(), false, "the page is not left on its loading picture");
  await still.getByLabel("Range").selectOption("90");
  await still.getByLabel("Sort by").selectOption("likes");
  await still.getByRole("button", { name: "Apply" }).click();
  await still.waitForURL(/range=90.*sort=likes/);
  // The whole page of posts is there, not the first piece of it.
  assert.equal(await still.locator(".post-link").count(), 20);
  assert.ok(await still.locator(".post-link").last().isVisible());
  await noSidewaysScroll(still, "posts without JavaScript");
  await shot(still, "posts-without-javascript");
  // Dates can be chosen as well: the fields come with the answer to "Choose dates".
  await still.getByLabel("Range").selectOption("custom");
  await still.getByRole("button", { name: "Apply" }).click();
  await still.getByLabel("From (UTC)").fill(new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10));
  await still.getByLabel("To (UTC)").fill(new Date().toISOString().slice(0, 10));
  await still.getByRole("button", { name: "Apply" }).click();
  await still.waitForURL(/range=custom&from=2/);
  assert.ok(await still.locator(".post-link").first().isVisible());
  assert.doesNotMatch(await still.locator("#content").innerText(), /Showing the default range/);
  await plain.close();
});

test("growth is shown for posts first read inside the range, apart from the strict change, on desktop and phone", async () => {
  for (const viewport of [SIZES.desktop, SIZES.narrow]) {
    const dana = await app.as("dana", { viewport });
    await open(dana.page, `${app.scope("danaPersonal")}?range=90`);
    const text = await content(dana.page);
    // Nothing was read before the range: the strict change says so once instead of filling a card with it.
    assert.equal(text.match(/not measurable/gi).length, 1);
    // Likes since first reading: 240 - 100, 75 - 30, and 500 above 2^53 = 685. The kiln post has one exact count.
    assert.match(text, /Since first reading[\s\S]*Likes\s+\+685\s+3 posts/);
    // Impressions: 6,500 - 2,000, 1,500 - 700 and 21,000 - 900 = 25,400.
    assert.match(text, /Impressions\s+\+25,400\s+3 posts/);
    const facts = await (await dana.context.request.get(`/api/v1/scopes/${app.ids.scopes.danaPersonal}/overview?from=${new Date(Date.now() - 90 * 86_400_000).toISOString()}`)).json();
    assert.equal(facts.growthSinceFirst[0].metrics.find((item) => item.metric === "likes").netChange, "685");
    // The line ends at the figure above it.
    const chart = dana.page.getByRole("slider", { name: /gained/ });
    await chart.focus();
    await dana.page.keyboard.press("End");
    assert.match(await dana.page.locator(".chart-tip").first().innerText(), /^\+\d/);
    // The kiln post's newest likes are rounded (1.2K); its exact 40 still counts, and that is said.
    await dana.page.getByText("How these numbers are made").click();
    assert.match(await content(dana.page), /1 post uses an older reading/);
    await noSidewaysScroll(dana.page, "typed overview");
    await axe(dana.page, "typed overview");
    await shot(dana.page, `overview-typed-${viewport.width}`);
    await dana.context.close();
  }
});

test("posts sort, search and filter, pages keep the order, and missing values come last", async () => {
  for (const viewport of [SIZES.desktop, SIZES.narrow]) {
    const dana = await app.as("dana", { viewport });
    const names = () => dana.page.locator(".post-link").allInnerTexts();
    await open(dana.page, app.scope("danaPersonal", "posts"));
    await dana.page.getByLabel("Sort by").selectOption({ label: "Likes" });
    await dana.page.waitForURL(/sort=likes/);
    await ready(dana.page);
    assert.deepEqual((await names()).map((name) => name.slice(0, 6)), ["A very", "Teapot", "Mug ha", "Kiln o"]);
    // 40 is the kiln post's last exact count, with its date and the rounded one beside it.
    assert.match(await dana.page.locator("tr", { hasText: "Kiln opening" }).innerText(), /40\s*read \d+ \w+( \d{4})?; now about 1\.2K/);
    await dana.page.getByLabel("Order").selectOption("asc");
    await dana.page.waitForURL(/order=asc/);
    await ready(dana.page);
    assert.equal((await names())[0], "Kiln opening");
    await dana.page.getByLabel("Sort by").selectOption("engagement_rate");
    await dana.page.waitForURL(/sort=engagement_rate/);
    await ready(dana.page);
    // The two without a rate stay last in rising order too.
    assert.deepEqual((await names()).slice(0, 2).map((name) => name.slice(0, 6)), ["Teapot", "Mug ha"]);
    await dana.page.getByLabel("Search").fill("GLAZE");
    await dana.page.keyboard.press("Enter");
    await dana.page.waitForURL(/q=GLAZE/);
    await ready(dana.page);
    assert.deepEqual(await names(), ["Teapot glaze test"]);
    await open(dana.page, `${app.scope("danaPersonal", "posts")}?q=nothing-like-this`);
    assert.match(await content(dana.page), /No post matches/);
    await dana.page.getByRole("link", { name: "Clear the search" }).click();
    await ready(dana.page);
    assert.equal((await names()).length, 4);
    assert.doesNotMatch(await content(dana.page), /not provided by the source/);
    await noSidewaysScroll(dana.page, "typed posts");
    await axe(dana.page, "typed posts");
    await dana.context.close();
  }
  // Two pages of a sorted list on a busy account: no post twice, none skipped.
  await open(page, `${only("posts", "northwind", 90)}&sort=growth.likes`);
  const first = await page.locator(".post-link").allInnerTexts();
  await page.getByRole("link", { name: "More posts" }).click();
  await page.waitForURL(/cursor=/);
  await ready(page);
  const second = await page.locator(".post-link").allInnerTexts();
  const stored = (await api(`/scopes/${app.ids.scopes.northwind}/analytics/posts?limit=100&from=${new Date(Date.now() - 90 * 86_400_000).toISOString()}&accountId=${app.ids.accounts.northwind}&sort=growth.likes`)).items.map((item) => item.manualKey ?? `Post ${item.externalPostId}`);
  assert.deepEqual([...first, ...second].slice(0, 40), stored.slice(0, 40));
});

/** Three posts of very different ages; the oldest gained most. */
async function rankedPosts(bo) {
  const scope = `/api/v1/scopes/${app.ids.scopes.boPersonal}`;
  const send = async (path, data) => { const response = await bo.context.request.post(scope + path, { headers: { origin: app.base }, data }); assert.ok(response.ok(), `${path} ${response.status()} ${await response.text()}`); return response.json(); };
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const { accountId } = await send("/accounts", { platform: "x", displayHandle: "bo_makes" });
  for (const [name, published, readings] of [
    ["The 2024 thread", "2024-03-01T12:00:00.000Z", [[9, "90000"], [1, "400000"]]],
    ["Seventy-five days old", ago(75), [[70, "3000"], [1, "150000"]]],
    ["Posted this week", ago(5), [[4, "100"], [1, "1000"]]],
  ]) {
    const { postId } = await send(`/accounts/${accountId}/posts`, { dedupKey: name, publishedAt: published });
    for (const [days, impressions] of readings) await send(`/posts/${postId}/observations`, { observedAt: ago(days), observationKey: `${name}-${days}`, impressions, likes: "10" });
  }
}

test("top posts lead with what gained most, whatever its age, and a start long before the range is said", async () => {
  const bo = await app.as("bo");
  await rankedPosts(bo);
  await open(bo.page, `${app.scope("boPersonal")}?range=7`);
  const ranked = await bo.page.locator(".ranked li").allInnerTexts();
  assert.deepEqual(ranked.map((text) => /\+[\d,]+/.exec(text)[0]), ["+310,000", "+147,000", "+900"]);
  assert.match(ranked[0], /The 2024 thread[\s\S]*published 1 Mar 2024/);
  assert.match(ranked[1], /longer than the range/);
  assert.match(ranked[2], /since first reading/);
  const text = await content(bo.page);
  // 310,000 + 147,000 is the figure; the 900 is said apart from it.
  assert.match(text, /Change over the range\s+Impressions\s+\+457,000\s+2 posts\s+since/);
  assert.match(text, /This covers a longer time than the range[\s\S]*For 1 of 2 posts/);
  assert.match(text, /Apart from that: \+900 impressions/);
  // Another count is named when it did not move.
  await open(bo.page, `${app.scope("boPersonal")}?range=7&chart=x:likes:window`);
  assert.match(await content(bo.page), /No post gained likes in this range/);
  for (const [name, viewport] of [["1440", { width: 1440, height: 900 }], ["390", SIZES.narrow]]) for (const colorScheme of ["light", "dark"]) {
    await bo.page.setViewportSize(viewport);
    await bo.page.emulateMedia({ colorScheme });
    await open(bo.page, `${app.scope("boPersonal")}?range=7`);
    await noSidewaysScroll(bo.page, `ranked ${name}`);
    await axe(bo.page, `ranked ${name} ${colorScheme}`);
    await shot(bo.page, `ranked-overview-${name}-${colorScheme}`);
  }
  await bo.context.close();
});

test("an Instagram post shows its views in the list and the overview, and no impressions", async () => {
  const scope = `/api/v1/scopes/${app.ids.scopes.blank}`;
  const send = async (path, data) => { const response = await context.request.post(scope + path, { headers: { origin: app.base }, data }); assert.ok(response.ok(), `${path} ${response.status()}`); return response.json(); };
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const { accountId } = await send("/accounts", { platform: "instagram", displayHandle: "blank.room" });
  const { postId } = await send(`/accounts/${accountId}/posts`, { dedupKey: "studio reel", publishedAt: ago(5) });
  for (const [days, views, reach] of [[4, "300", "250"], [1, "900", "600"]]) await send(`/posts/${postId}/observations`, { observedAt: ago(days), observationKey: `ig-${days}`, likes: "20", views, reach });
  await open(page, app.scope("blank", "posts"));
  const row = await page.getByRole("table", { name: /Posts by/ }).innerText();
  assert.match(row, /Views/);
  assert.match(row, /900/);
  assert.doesNotMatch(row, /Impressions/);
  assert.deepEqual((await page.getByLabel("Sort by").locator("option").allInnerTexts()).filter((name) => /impressions|views|reach/i.test(name)), ["Views", "Reach (estimated)", "Views gained", "Reach (estimated) gained"]);
  await open(page, `${app.scope("blank")}?range=30`);
  const overview = await content(page);
  assert.match(overview, /Views\s+\+600\s+1 post/);
  assert.match(overview, /Posts published in the range[\s\S]*Views\s+900/);
  // Reach counts people, so it has no total and no summed growth.
  assert.doesNotMatch(overview, /Impressions|Reach/);
  assert.equal(await page.getByRole("link", { name: "Update counts" }).getAttribute("href"), `${app.scope("blank", "update")}?accountId=${accountId}`);
});

test("an account without posts shows one next step", async () => {
  const dana = await app.as("dana");
  await open(dana.page, `${app.scope("danaPersonal")}?accountId=${app.ids.accounts.danaLong}`);
  const text = await content(dana.page);
  assert.match(text, /Add your first post/);
  assert.doesNotMatch(text, /Unavailable|Not measurable|not available|No value/i);
  assert.equal(await dana.page.locator("#content").getByRole("link").count(), 1);
  await noSidewaysScroll(dana.page, "no posts");
  await dana.page.setViewportSize(SIZES.narrow);
  for (const section of ["overview", "posts", "audience", "analyst", "accounts"]) { await open(dana.page, app.scope("danaPersonal", section)); await noSidewaysScroll(dana.page, `${section} with a long handle`); }
  await open(dana.page, `${app.scope("danaPersonal", "posts")}/${app.ids.posts.danaHuge}`);
  await noSidewaysScroll(dana.page, "a long title");
  assert.match(await dana.page.locator(".chart svg").first().innerHTML(), /×10/);
  await dana.context.close();
});

test("a chart reads real observation times by pointer and keyboard, and a gap is not a zero", async () => {
  await open(page, post("gap", "?metric=likes"));
  const stored = (await api(`/scopes/${app.ids.scopes.northwind}/posts/${app.ids.posts.gap}/observations`)).items;
  const chart = page.getByRole("slider", { name: /^Likes: 23 readings/ });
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
  assert.match(await chart.getAttribute("aria-valuetext"), /^190 at .* UTC/);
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
  assert.match(text, /Not measurable\s+fewer than two exact readings/);
  assert.match(text, /One reading gives a count, not a rate/);

  await open(page, post("approximate"));
  const chart = page.getByRole("slider", { name: /^Likes: 3 readings/ });
  await chart.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.match(await page.locator(".chart-tip").innerText(), /About 1\.2K[\s\S]*Approximate, so it is not plotted/);
  assert.equal(await chart.locator("polyline").count(), 0);

  await open(page, post("corrected"));
  const fixed = page.getByRole("slider", { name: /^Likes: 3 readings/ });
  await fixed.focus();
  for (let index = 0; index < 2; index += 1) await page.keyboard.press("ArrowRight");
  assert.match(await page.locator(".chart-tip").innerText(), /^205[\s\S]*Corrected .* it was 2,050/);
  await page.getByText("All readings as a table").click();
  assert.match(await page.getByRole("region", { name: "Stored readings" }).innerText(), /205\s*was 2,050/);

  await open(page, post("zero", "?metric=impressions"));
  text = await content(page);
  assert.match(text, /Impressions\s+0\s+Read/);
  assert.match(text, /Engagement rate\s+Unavailable\s+impressions are 0/);

  await open(page, post("unobserved"));
  assert.match(await content(page), /no value is assumed, not even 0/);
  assert.equal(await page.locator(".chart").count(), 0);

  await open(page, post("undated"));
  assert.match(await content(page), /publish time missing/);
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
  await page.getByText("Which and why").click();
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
  const chart = page.getByRole("slider", { name: /^Followers: 165 readings/ });
  // Three days without a run, and one failed run, split the line in three.
  assert.equal(await chart.locator("polyline").count(), 3);
  assert.match(await content(page), /Age, gender, location and unique reach are not collected/);
  await axe(page, "audience");
  await open(page, only("audience", "fieldNotes", 30));
  assert.match(await content(page), /No count[\s\S]*Add the first one below/);
});
