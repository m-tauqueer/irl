import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, ready, shot } from "./helpers.mjs";

// Decision 0025: putting data in by hand, in the reader's own time zone, on a desktop and a phone.
let app;
test.before(async () => { app = await launch("irl_fixture_entry"); });
test.after(() => app?.close());
const H = 3_600_000;
const card = (page, handle) => page.getByRole("region", { name: handle, exact: true });
/** A moment as a person in Kolkata (UTC+5:30, no clock changes) reads it off the wall. */
const wall = (at) => new Date(at.getTime() + 5.5 * H).toISOString().slice(0, 16);
const minutesAgo = (minutes) => new Date(Math.floor(Date.now() / 60_000) * 60_000 - minutes * 60_000);
const stored = async (context, url) => (await context.request.get(`/api/v1${new URL(url).pathname}/observations`)).json();
const said = (page, text) => page.locator("#content").getByText(text).waitFor();
async function look(page, name) { await axe(page, name); await noSidewaysScroll(page, name); await shot(page, name); }

test("a new person reaches a first chart in one form, then corrects and withdraws a reading", async () => {
  const { page, context } = await app.as("alice", { timezoneId: "Asia/Kolkata" });
  await open(page, app.scope("blank", "accounts"));
  assert.equal(await page.getByLabel("Platform").locator("option").count(), 3);
  await page.getByLabel(/^Handle or profile/).fill("https://x.com/new_desk?s=20");
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await card(page, "@new_desk").waitFor();
  // The form is open on an account that has nothing yet. The time zone is shown, and the time is filled in.
  const form = card(page, "@new_desk");
  await form.getByLabel("Link or text").fill("https://x.com/new_desk/status/1?s=20");
  const published = minutesAgo(300);
  await form.getByLabel(/^Published at \(your time, Asia\/(Kolkata|Calcutta)\)/).fill(wall(published));
  await form.getByLabel("Likes", { exact: true }).fill("18,900");
  await look(page, "entry-first-post-desktop");
  await form.getByRole("button", { name: "Add post" }).click();
  await page.waitForURL(/\/posts\/[0-9a-f-]{36}$/);
  await ready(page);
  await page.getByRole("slider", { name: /^Likes: 1 observation from/ }).waitFor();
  const postUrl = page.url();
  const first = (await stored(context, postUrl)).items[0];
  assert.equal(first.metrics.likes.value, "18900");
  assert.ok(Date.now() - Date.parse(first.observedAt) < 3 * 60_000);
  assert.equal((await stored(context, postUrl)).post.publishedAt, published.toISOString());
  assert.equal(await page.getByRole("link", { name: /^open the post/ }).getAttribute("href"), "https://x.com/new_desk/status/1");

  // A second reading at a chosen local time; pressing twice stores it once.
  const earlier = minutesAgo(120);
  await page.getByLabel("Likes", { exact: true }).fill("1200");
  await page.getByLabel("Impressions", { exact: true }).fill("1.2K");
  await page.getByLabel(/^Read at/).fill(wall(earlier));
  await page.getByRole("button", { name: "Add reading" }).dblclick();
  await said(page, "Reading stored.");
  assert.deepEqual((await stored(context, postUrl)).items.map((item) => [item.observedAt === earlier.toISOString(), item.metrics.likes.value, item.metrics.impressions.display]), [[true, "1200", "1.2K"], [false, "18900", null]]);

  // The same time again: nothing is stored, and the reading that is there can be corrected.
  await page.getByLabel("Likes", { exact: true }).fill("1300");
  await page.getByLabel(/^Read at/).fill(wall(earlier));
  await page.getByRole("button", { name: "Add reading" }).click();
  await said(page, /There is already a reading for .* UTC\. Nothing was stored\./);
  await page.getByRole("link", { name: "Correct that reading" }).click();
  await ready(page);
  assert.equal(await page.locator("#correct").getByLabel("Impressions", { exact: true }).inputValue(), "1.2K");
  await page.locator("#correct").getByLabel("Likes", { exact: true }).fill("1300");
  await look(page, "entry-correct-desktop");
  await page.getByRole("button", { name: "Save correction" }).click();
  await page.waitForURL(/\?metric=likes$/);
  await ready(page);
  await page.getByText("All readings as a table").click();
  assert.match(await page.getByRole("region", { name: "Stored readings" }).innerText(), /1,300\s*was 1,200/);

  // The mistyped first one is withdrawn: the chart keeps the rest.
  await page.getByRole("link", { name: /^Correct the reading/ }).first().click();
  await ready(page);
  await page.getByRole("button", { name: "Withdraw reading" }).click();
  await page.getByRole("button", { name: "Yes, withdraw reading" }).click();
  await page.waitForURL(/\?metric=likes$/);
  await page.getByRole("slider", { name: /^Likes: 1 observation from/ }).waitFor();
  assert.deepEqual((await stored(context, postUrl)).items.map((item) => item.metrics.likes.value), ["1300"]);
  await context.close();
});

test("mistakes are named: an unclear count, a future time and a mistyped year", async () => {
  const { page, context } = await app.as("alice", { viewport: SIZES.narrow, timezoneId: "UTC" });
  await open(page, app.scope("northwind", "accounts"));
  const form = card(page, "@field_notes");
  await form.getByText("Add a post", { exact: true }).click();
  await form.getByLabel("Link or text").fill("A thought worth keeping");
  const at = (date) => form.getByLabel(/^Published at/).fill(date.toISOString().slice(0, 16));
  const add = () => form.getByRole("button", { name: "Add post" }).click();
  await at(new Date(Date.now() + 26 * H));
  await add();
  await said(page, /The publish time is in the future/);
  await at(new Date("2005-01-01T12:00:00Z"));
  await add();
  await said(page, /X opened on 21 Mar 2006, so the publish time cannot be earlier\. Check the year\./);
  await at(new Date(Date.now() - 3 * H));
  // The browser stops an unclear count before anything is sent.
  await form.getByLabel("Likes", { exact: true }).fill("1,2");
  await add();
  assert.equal(await form.getByLabel("Likes", { exact: true }).evaluate((element) => element.validity.patternMismatch), true);
  await form.getByLabel("Likes", { exact: true }).fill("1,204");
  await look(page, "entry-add-post-phone");
  await add();
  await page.waitForURL(/\/posts\/[0-9a-f-]{36}$/);
  await ready(page);
  assert.match(await content(page), /A thought worth keeping[\s\S]*1,204/);
  await look(page, "entry-post-phone");
  assert.match(await content(page), /No comparison: a speed needs two readings/);
  // The open table scrolls inside its own frame.
  await page.getByText("All readings as a table").click();
  await noSidewaysScroll(page, "readings table on a phone");
  await page.getByRole("link", { name: "Fix this number" }).click();
  await page.locator("#correct").getByLabel("Likes", { exact: true }).waitFor();
  assert.equal(await page.locator("#correct").getByLabel("Likes", { exact: true }).inputValue(), "1204");
  await page.getByRole("link", { name: "Cancel" }).click();
  await ready(page);
  // Rename it, then remove it; its name is free again.
  await page.getByText("Edit name, link, text or publish time").click();
  await page.getByLabel("Name", { exact: true }).fill("Kept thought");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("heading", { level: 1, name: "Kept thought" }).waitFor();
  await page.getByText("Remove this post").click();
  await page.getByRole("button", { name: "Remove post" }).click();
  await page.getByRole("button", { name: "Yes, remove post" }).click();
  await page.waitForURL(/\/posts$/);
  await ready(page);
  assert.doesNotMatch(await content(page), /Kept thought/);
  const again = await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts.fieldNotes}/posts`, { headers: { origin: app.base }, data: { post: "Kept thought" } });
  assert.equal(again.status(), 201);
  await context.close();
});

test("a post from years ago is accepted and shows only what was read", async () => {
  const { page, context } = await app.as("alice", { timezoneId: "UTC" });
  await open(page, app.scope("northwind", "accounts"));
  const form = card(page, "@field_notes");
  await form.getByText("Add a post", { exact: true }).click();
  await form.getByLabel("Link or text").fill("An old favourite");
  await form.getByLabel(/^Published at/).fill("2024-05-01T09:00");
  await form.getByLabel("Likes", { exact: true }).fill("5,000");
  await form.getByRole("button", { name: "Add post" }).click();
  await page.waitForURL(/\/posts\/[0-9a-f-]{36}$/);
  await ready(page);
  assert.match(await content(page), /published 1 May 2024[\s\S]*5,000[\s\S]*Change per hour\s+Not measurable/);
  await look(page, "entry-older-post-desktop");
  await context.close();
});

test("a date is added to a post without one", async () => {
  const { page, context } = await app.as("alice", { timezoneId: "UTC" });
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.undated}`);
  await page.getByText("No publish time").waitFor();
  await page.getByLabel(/^Published at/).fill(new Date(Date.now() - 48 * H).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.locator(".page-head").getByText(/published \d/).waitFor();
  assert.equal(await page.getByText("No publish time").count(), 0);
  await context.close();
});

test("followers by hand from the Audience and Accounts pages, with a correction", async () => {
  const { page, context } = await app.as("alice", { viewport: SIZES.narrow, timezoneId: "UTC" });
  const audience = `${app.scope("northwind", "audience")}?accountId=${app.ids.accounts.fieldNotes}`;
  await open(page, audience);
  await page.getByLabel("Followers", { exact: true }).fill("1,000");
  await page.getByLabel(/^Read at/).fill(new Date(Date.now() - 24 * H).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Add follower count" }).click();
  await said(page, "Follower count stored.");
  await open(page, app.scope("northwind", "accounts"));
  await card(page, "@field_notes").getByText("Add a follower count").click();
  await card(page, "@field_notes").getByLabel("Followers", { exact: true }).fill("10500");
  await card(page, "@field_notes").getByRole("button", { name: /^Add follower count/ }).click();
  await said(page, "Follower count stored.");
  await open(page, audience);
  await page.getByText("+9,500").first().waitFor();
  await page.getByText("These readings as a table").click();
  await page.getByRole("link", { name: /^Correct the count/ }).first().click();
  await ready(page);
  await page.locator("#correct").getByLabel("Followers", { exact: true }).fill("1050");
  await page.getByRole("button", { name: "Save correction" }).click();
  await page.getByText("+50").first().waitFor();
  await page.getByText("These readings as a table").click();
  await look(page, "entry-followers-phone");
  assert.equal(await page.getByRole("link", { name: "Fix this number" }).count(), 1);
  await context.close();
});

test("a withdrawn imported row says so and can be brought back; a rename onto a twin asks first", async () => {
  const { page, context } = await app.as("alice", { timezoneId: "UTC" });
  const post = `/api/v1/scopes/${app.ids.scopes.northwind}/posts/${app.ids.posts.zero}`;
  await open(page, app.scope("northwind", "accounts"));
  await page.locator("#import").getByLabel("Account").selectOption({ label: "@field_notes" });
  await page.getByLabel("Rows").fill(`post_id,observed_at,observation_key,likes\n${app.ids.posts.zero},${minutesAgo(90).toISOString()},again,3`);
  const check = page.getByRole("button", { name: "Check file" });
  await check.click();
  await page.getByRole("button", { name: "Add 1 row" }).click();
  await page.getByText("Added 1 reading.").waitFor();
  const { items } = await (await context.request.get(`${post}/observations`)).json();
  assert.equal((await context.request.post(`${post}/observations/${items.at(-1).snapshotId}/withdraw`, { headers: { origin: app.base }, data: {} })).status(), 201);
  await check.click();
  await page.getByText(/it was imported before and then withdrawn/).waitFor();
  await page.getByRole("button", { name: "Bring back 1 withdrawn row" }).click();
  await page.getByRole("button", { name: "Add 1 row" }).click();
  await page.getByText("Added 1 reading.").waitFor();
  assert.equal((await (await context.request.get(`${post}/observations`)).json()).items.at(-1).metrics.likes.value, "3");
  const account = card(page, "@field_notes");
  await account.getByText("Rename", { exact: true }).click();
  await account.getByLabel(/^Handle or profile/).fill("https://x.com/northwind");
  await account.getByRole("button", { name: /^Save name/ }).click();
  await account.getByText(/already has an account called northwind/).waitFor();
  await account.getByRole("button", { name: "Cancel" }).click();
  await context.close();
});

test("an Instagram post takes its own counts, and they stay apart from impressions", async () => {
  const { page, context } = await app.as("alice", { timezoneId: "UTC" });
  await open(page, app.scope("alicePersonal", "accounts"));
  const add = page.locator("#add-account");
  await add.getByLabel("Platform").selectOption("instagram");
  await add.getByLabel(/^Handle or profile/).fill("https://www.instagram.com/gram.desk/");
  await add.getByRole("button", { name: "Add account" }).click();
  await card(page, "@gram.desk").waitFor();
  // The same account again is allowed, after a question.
  await add.getByLabel("Platform").selectOption("instagram");
  await add.getByLabel(/^Handle or profile/).fill("@Gram.Desk");
  await add.getByRole("button", { name: "Add account" }).click();
  await add.getByText(/already has an account called Gram\.Desk/).waitFor();
  await shot(page, "entry-duplicate-desktop");
  await add.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await page.getByRole("region", { name: /gram\.desk/i }).count(), 1);
  const form = card(page, "@gram.desk");
  assert.equal(await form.getByLabel(/Impressions/).count(), 0);
  await form.getByLabel("Link or text").fill("https://www.instagram.com/p/abc/?igsh=1");
  await form.getByLabel(/^Published at/).fill(new Date(Date.now() - 5 * H).toISOString().slice(0, 16));
  for (const [label, value] of [["Likes", "10"], ["Comments", "2"], ["Reposts", "1"], ["Views", "1,900"], ["Reach (estimated)", "1.4K"], ["Shares", "6"], ["Saves", "8"]]) await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByRole("button", { name: "Add post" }).click();
  await page.waitForURL(/\/posts\/[0-9a-f-]{36}$/);
  await ready(page);
  const tabs = await page.getByRole("navigation", { name: "Metric" }).innerText();
  assert.deepEqual(tabs.split("\n").map((line) => line.trim()).filter(Boolean), ["Likes", "Comments", "Reposts", "Views", "Reach (estimated)", "Shares", "Saves"]);
  await page.getByRole("link", { name: "Views", exact: true }).click();
  await page.getByRole("slider", { name: /^Views: 1 observation/ }).waitFor();
  await look(page, "entry-instagram-desktop");
  await open(page, app.scope("alicePersonal"));
  const overview = await content(page);
  assert.match(overview, /Views\s+1,900/);
  assert.doesNotMatch(overview, /Reach \(estimated\)/);
  await context.close();
});

for (const [size, viewport] of [["desktop", SIZES.desktop], ["phone", SIZES.narrow]]) test(`a quick update stores many posts at once, or says which row is wrong (${size})`, async () => {
  const { page, context } = await app.as(size === "phone" ? "bo" : "alice", { viewport, timezoneId: "UTC" });
  const due = `Due post ${size}`;
  await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts.fieldNotes}/posts`, { headers: { origin: app.base }, data: { post: due, publishedAt: new Date(Date.now() - 24 * H).toISOString() } });
  await open(page, `${app.scope("northwind", "update")}?accountId=${app.ids.accounts.fieldNotes}`);
  assert.match(await page.locator(".quick-post").first().innerText(), new RegExp(`${due}[\\s\\S]*Due: reading at 24 hours, until`));
  const row = (name) => page.getByRole("group", { name, exact: true });
  await look(page, `entry-quick-${size}`);
  await row("launch-teaser").getByLabel("Likes", { exact: true }).fill(size === "phone" ? "1,055" : "1,044");
  await row("press-quote").getByLabel("Likes", { exact: true }).fill("301");
  // The launch teaser is five hours old, so ten hours ago is before it was published.
  await page.getByLabel(/^Read at/).fill(new Date(Date.now() - 10 * H).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Save readings" }).click();
  await said(page, /Nothing was stored\. One post needs a look/);
  await row("launch-teaser").getByText(/before the post was published/).waitFor();
  assert.equal(await row("press-quote").getByLabel("Likes", { exact: true }).inputValue(), "301");
  await look(page, `entry-quick-refused-${size}`);
  await page.getByLabel(/^Read at/).fill(new Date(Date.now() - (size === "phone" ? 10 : 20) * 60_000).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Save readings" }).click();
  await said(page, "Stored 2 readings.");
  await row("launch-teaser").getByText(size === "phone" ? "Last: 1,055" : "Last: 1,044").waitFor();
  assert.equal(await row(due).getByText(/^Due:/).count(), 1);
  assert.equal(await row("launch-teaser").getByLabel("Likes", { exact: true }).inputValue(), "");
  await context.close();
});

test("a member sees no way to enter counts", async () => {
  const { page, context } = await app.as("cleo");
  await open(page, app.scope("northwind", "update"));
  assert.match(await content(page), /Owners and admins enter counts/);
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.cold}`);
  assert.equal(await page.getByRole("button", { name: /Add reading|Remove post|Save changes/ }).count() + await page.getByRole("link", { name: /^Correct/ }).count(), 0);
  await context.close();
});
