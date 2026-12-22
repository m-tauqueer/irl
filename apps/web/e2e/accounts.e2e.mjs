import assert from "node:assert/strict";
import test from "node:test";
import { content, launch, open, ready } from "./helpers.mjs";

let app;
test.before(async () => { app = await launch("irl_fixture_accounts"); });
test.after(() => app?.close());
const card = (page, handle) => page.getByRole("region", { name: handle, exact: true });
const controls = async (page, handle) => card(page, handle).locator("button:visible, a.btn:visible").evaluateAll((items) => items.map((item) => item.firstChild.textContent));

test("controls follow the role; every role sees the same health", async () => {
  const seen = {};
  for (const [person, scope] of [["alice", "northwind"], ["bo", "northwind"], ["cleo", "northwind"], ["cleo", "cleoPersonal"]]) {
    const { page, context } = await app.as(person);
    await open(page, app.scope(scope, "accounts"));
    if (scope === "northwind") {
      seen[person] = {};
      for (const handle of ["@northwind", "@northwind_press", "@northwind_beta", "@field_notes", "@northwind_archive"]) seen[person][handle] = await controls(page, handle);
      const text = await content(page);
      assert.match(text, /Reconnect required[\s\S]*Source turned off|Source turned off[\s\S]*Reconnect required/);
      assert.equal(await page.getByText("Import observations").count(), person === "cleo" ? 0 : 1);
      assert.equal(await page.getByText("Add a post by hand").count(), person === "cleo" ? 0 : 6);
      assert.equal(await page.getByText("An owner or admin manages this connection.").count(), person === "cleo" ? 2 : 0);
    } else {
      assert.deepEqual(await controls(page, "@cleo_private"), []);
      assert.equal(await page.getByText("Import observations").count(), 1);
    }
    await context.close();
  }
  const manager = { "@northwind": ["Refresh now", "Disconnect"], "@northwind_press": ["Disconnect"], "@northwind_beta": ["Disconnect"], "@field_notes": [], "@northwind_archive": [] };
  assert.deepEqual(seen.alice, manager);
  assert.deepEqual(seen.bo, manager);
  assert.deepEqual(seen.cleo, { "@northwind": ["Refresh now"], "@northwind_press": [], "@northwind_beta": [], "@field_notes": [], "@northwind_archive": [] });
});

test("a member refresh queues once, joins running work, and says when it is refused", async () => {
  const { page, context } = await app.as("cleo");
  await open(page, app.scope("northwind", "accounts"));
  const refresh = page.getByRole("button", { name: "Refresh now: @northwind", exact: true });
  await refresh.click();
  await card(page, "@northwind").getByText("Refresh queued. New counts").waitFor();
  await card(page, "@northwind").locator(".badge", { hasText: "Refresh queued" }).waitFor();
  await refresh.click();
  await card(page, "@northwind").getByText("already running for this account").waitFor();
  // A held account offers no refresh, and says when it can resume.
  assert.equal(await page.getByRole("button", { name: "Refresh now: @northwind_labs" }).count(), 0);
  assert.match(await card(page, "@northwind_labs").innerText(), /Collection can resume after \d+[\s\S]*Refresh is off: on hold/);
  // Harbor Labs has a refresh allowance of zero: a real quota denial from the API.
  await open(page, app.scope("harbor", "accounts"));
  await page.getByRole("button", { name: "Refresh now: @harborlabs" }).click();
  await card(page, "@harborlabs").getByText("refresh allowance for this scope or installation is used up").waitFor();
  assert.equal(await card(page, "@harborlabs").getByText("Refresh queued").count(), 0);
  // Reconnect-required and source-disabled refusals hold at the API, not only in the page.
  const post = (account) => context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts[account]}/refresh`, { headers: { origin: app.base }, data: { requestIdentity: `direct-${account}` } });
  for (const [account, status, code] of [["labs", 429, "PROVIDER_RATE_LIMITED"], ["press", 409, "REAUTH_REQUIRED"], ["sourceOff", 409, "CAPABILITY_UNAVAILABLE"], ["archive", 409, "CAPABILITY_UNAVAILABLE"]]) {
    const response = await post(account);
    assert.deepEqual([response.status(), (await response.json()).code], [status, code]);
  }
  await context.close();
});

test("an owner adds an account, a post and counts by hand; a retry stores nothing twice", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("blank", "accounts"));
  await page.getByLabel("Handle").fill("new_desk");
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await card(page, "@new_desk").waitFor();
  await page.getByText("Add a post by hand").click();
  await page.getByLabel("Your name for it").fill("first-note");
  const published = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 16);
  await page.getByLabel("Published at (UTC)").fill(published);
  await page.getByRole("button", { name: "Add post" }).click();
  await page.waitForURL(/\/posts\/[0-9a-f-]{36}$/);
  await ready(page);
  assert.match(await content(page), /first-note[\s\S]*Nothing observed yet/);
  const typed = new Date(Date.now() - 2 * 3_600_000).toISOString().slice(0, 16);
  await page.getByLabel("Observed at (UTC)").fill(typed);
  await page.getByLabel("Likes", { exact: true }).fill("41");
  await page.getByLabel("Impressions", { exact: true }).fill("1.2K");
  await page.getByRole("button", { name: "Add observation" }).click();
  await page.locator("#content").getByText("Observation stored.").waitFor();
  await page.getByRole("slider", { name: /^Likes: 1 observation from/ }).waitFor();
  const [again] = await Promise.all([page.waitForResponse((response) => response.url().endsWith("/observations") && response.request().method() === "POST"), page.getByRole("button", { name: "Add observation" }).click()]);
  const repeated = await again.json();
  const id = page.url().split("/").at(-1);
  const stored = await (await context.request.get(`/api/v1/scopes/${app.ids.scopes.blank}/posts/${id}/observations`)).json();
  assert.deepEqual([again.status(), repeated.created, repeated.snapshotId, stored.total], [201, false, stored.items[0].snapshotId, 1]);
  // The typed time is UTC whatever the browser's own zone.
  assert.equal(stored.items[0].observedAt, `${typed}:00.000Z`);
  assert.deepEqual([stored.items[0].metrics.replies.value, stored.items[0].metrics.impressions.display], [null, "1.2K"]);
  await context.close();
});

test("a LinkedIn account is manual, unverified and offers no connection", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("blank", "accounts"));
  await page.getByLabel("Platform").selectOption("linkedin");
  await page.getByLabel("Handle").fill("https://www.linkedin.com/company/harbor-test/");
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  const added = card(page, "linkedin.com/company/harbor-test");
  await added.waitFor();
  assert.match(await added.innerText(), /not a verified profile, company page, going by the address entered[\s\S]*Automatic collection is unavailable/);
  assert.equal(await added.getByText(/^Connect/).count(), 0);
  assert.equal(await added.getByText("Add a post by hand").count(), 1);
  await context.close();
});

test("a CSV is checked, reviewed and added once; excluded rows need a decision", async () => {
  const { page, context } = await app.as("bo", { timezoneId: "Asia/Kolkata" });
  await open(page, app.scope("northwind", "accounts"));
  await page.getByText("Other CSV", { exact: true }).click();
  await page.getByRole("region", { name: "Import observations" }).getByLabel("Account").selectOption({ label: "@field_notes" });
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const rows = ["post_id,observed_at,observation_key,likes,replies,reposts,impressions", `${app.ids.posts.cold},${at},csv-1,33,,2,900`, `${app.ids.posts.cold},not a time,csv-2,34,,,`, `${app.ids.posts.alicePrivate},${at},csv-3,99,,,`];
  await page.getByLabel("CSV file").setInputFiles({ name: "counts.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByText("1 of 3 rows can be added to @field_notes.").waitFor();
  const panel = await page.locator("#import").innerText();
  assert.match(panel, /33\s+missing\s+2\s+900/);
  assert.match(panel, /Row \d: the time is not ISO 8601 with a zone/);
  assert.match(panel, /Row \d: the post is not on this account/);
  const add = page.getByRole("button", { name: "Add 1 row" });
  assert.ok(await add.isDisabled());
  await page.getByLabel(/Add the valid rows/).check();
  await add.click();
  await page.getByText("Added 1 observation.").waitFor();
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByText("0 of 3 rows can be added to @field_notes.").waitFor();
  assert.equal(await page.getByRole("button", { name: /^Add \d+ rows?$/ }).count(), 0);
  await context.close();
});

test("disconnecting asks first, then keeps the history", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "accounts"));
  await page.getByRole("button", { name: "Disconnect: @northwind", exact: true }).click();
  await page.getByRole("button", { name: "Yes, disconnect" }).click();
  await card(page, "@northwind").locator(".badge", { hasText: "Disconnected" }).waitFor();
  assert.deepEqual(await controls(page, "@northwind"), []);
  await open(page, `${app.scope("northwind", "posts")}?range=30&accountId=${app.ids.accounts.northwind}`);
  assert.equal(await page.locator(".post-link").count(), 20);
  await context.close();
});
