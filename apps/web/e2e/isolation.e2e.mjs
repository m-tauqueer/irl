import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { content, launch, open, ready, scopeLabel } from "./helpers.mjs";

const pg = createRequire(new URL("../../api/package.json", import.meta.url))("pg");

// P06.S03.T02: two users, two workspaces, delayed answers, tabs, exports, a removed member and known Personal ids.
let app;
test.before(async () => { app = await launch("irl_fixture_isolation"); });
test.after(() => app?.close());
const S = (key) => app.ids.scopes[key];
const slow = (key, ms) => fetch(`${app.api}/fixture/delay?scope=${S(key)}&ms=${ms}`, { method: "POST" });
const NORTHWIND = /@northwind|field_notes|launch-teaser/;
const HARBOR = /harborlabs/;

// Every scoped route is read from the controllers, so a new one without a case here fails the suite.
const controllers = new URL("../../api/src/", import.meta.url);
const ROUTES = readdirSync(controllers).filter((name) => name.endsWith(".controller.ts")).flatMap((name) => [...readFileSync(new URL(name, controllers), "utf8").matchAll(/@(Get|Post)\("((?:scopes|workspaces)\/:scopeId[^"]*)"\)/g)].map((match) => ({ method: match[1].toUpperCase(), template: match[2] })));
const minute = () => new Date(Date.now() - 60_000).toISOString();
const observation = () => ({ observedAt: minute(), observationKey: "probe", likes: "1" });
const BODIES = {
  "scopes/:scopeId/accounts": () => ({ platform: "x", displayHandle: "probe" }),
  "scopes/:scopeId/accounts/:accountId/disconnect": () => ({}),
  "scopes/:scopeId/oauth/start": (ids) => ({ provider: "x", intendedAccountId: ids.account, returnPath: "/personal" }),
  "scopes/:scopeId/accounts/:accountId/verify": () => ({}),
  "scopes/:scopeId/account-reviews/:reviewId/decide": () => ({ decision: "approve" }),
  "scopes/:scopeId/accounts/:accountId/refresh": () => ({ requestIdentity: "probe" }),
  "scopes/:scopeId/accounts/:accountId/posts": () => ({ dedupKey: "probe" }),
  "scopes/:scopeId/posts/:postId/observations": observation,
  "scopes/:scopeId/accounts/:accountId/posts/:postId/observations": observation,
  "scopes/:scopeId/accounts/:accountId/rename": () => ({ displayHandle: "probe" }),
  "scopes/:scopeId/posts/:postId/edit": () => ({ name: "probe" }),
  "scopes/:scopeId/posts/:postId/remove": () => ({}),
  "scopes/:scopeId/posts/:postId/observations/:readingId/correct": () => ({ observationKey: "probe", likes: "1" }),
  "scopes/:scopeId/posts/:postId/observations/:readingId/withdraw": () => ({}),
  "scopes/:scopeId/accounts/:accountId/followers": () => ({ observedAt: minute(), observationKey: "probe", followers: "1" }),
  "scopes/:scopeId/accounts/:accountId/followers/:readingId/correct": () => ({ observationKey: "probe", followers: "1" }),
  "scopes/:scopeId/accounts/:accountId/followers/:readingId/withdraw": () => ({}),
  "scopes/:scopeId/accounts/:accountId/quick-update": (ids) => ({ observedAt: minute(), observationKey: "probe", posts: [{ postId: ids.post, likes: "1" }] }),
  "scopes/:scopeId/reports": (ids) => ({ postId: ids.post, requestIdentity: "probe" }),
  "scopes/:scopeId/imports/preview": (ids) => ({ accountId: ids.account, format: "irl-import-csv-v1", content: `post_id,observed_at,observation_key,likes,replies,reposts,impressions\n${ids.post},${minute()},probe,1,,,\n` }),
  "scopes/:scopeId/imports/:importId/commit": () => ({ expectedAdditions: 1 }),
  "scopes/:scopeId/refresh": () => ({}),
  "scopes/:scopeId/erasure": () => ({}),
  "scopes/:scopeId/erasure/confirm": () => ({ confirmation: NOBODY, phrase: "Personal" }),
  "workspaces/:scopeId/invites": () => ({ email: "probe@example.com", role: "MEMBER" }),
  "workspaces/:scopeId/invites/:inviteId/revoke": () => ({}),
  "workspaces/:scopeId/leave": () => ({}),
  "workspaces/:scopeId/transfer": (ids) => ({ userId: ids.user }),
  "workspaces/:scopeId/members/:userId/remove": () => ({}),
};
/** Routes that also take a record id in the query. */
const QUERIES = { "scopes/:scopeId/audience": ["accountId"], "scopes/:scopeId/overview": [null, "accountId"], "scopes/:scopeId/analytics/posts": [null, "accountId"], "scopes/:scopeId/oauth/x/start": ["accountId"], "scopes/:scopeId/export/posts.csv": [null, "accountId"], "scopes/:scopeId/export/readings.csv": [null, "accountId"] };
const NAMES_A_RECORD = /:(postId|accountId|reportId|importId|reviewId|readingId)/;
const NOBODY = "00000000-0000-4000-8000-0000000000aa";

/** One request per route (and per query form). `foreign` keeps to requests that name one of the given records. */
function requests(scopeId, ids, foreign) {
  return ROUTES.flatMap(({ method, template }) => {
    const path = `/${template}`.replace(":scopeId", scopeId).replace(":postId", ids.post).replace(":accountId", ids.account).replace(":reportId", ids.report).replace(":userId", ids.user).replace(/:(importId|inviteId|reviewId|readingId)/, NOBODY);
    if (method === "POST") {
      assert.ok(BODIES[template], `no case for POST ${template}`);
      const data = BODIES[template](ids);
      const named = NAMES_A_RECORD.test(template) || Object.values(data).some((value) => value === ids.account || value === ids.post);
      return foreign && !named ? [] : [{ method, template, path, data }];
    }
    return (QUERIES[template] ?? [null]).filter((name) => !foreign || name !== null || NAMES_A_RECORD.test(template)).map((name) => ({ method, template, path: name ? `${path}?${name}=${ids.account}` : path }));
  });
}
const send = (context, { method, path, data }) => method === "GET" ? context.request.get(`/api/v1${path}`, { maxRedirects: 0 }) : context.request.post(`/api/v1${path}`, { headers: { origin: app.base }, data });

/** A fingerprint of every row that belongs to a scope, in every table. */
async function fingerprint() {
  const client = new pg.Client({ connectionString: app.databaseUrl });
  await client.connect();
  try {
    const tables = await client.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'scope_id' ORDER BY 1");
    assert.ok(tables.rows.length > 10);
    const result = {};
    for (const { table_name: name } of tables.rows) result[name] = (await client.query(`SELECT count(*)::int AS rows, md5(string_agg(t::text, '|' ORDER BY t::text)) AS hash FROM "${name}" t`)).rows[0];
    return result;
  } finally { await client.end(); }
}

/** Every request is refused with exactly this code, says nothing private, and changes no stored row. */
async function refused(context, person, scopeId, ids, status, code) {
  const before = await fingerprint();
  const list = requests(scopeId, ids, status === 404);
  for (const request of list) {
    const response = await send(context, request);
    const text = await response.text();
    const label = `${person} ${request.method} ${request.path}: ${response.status()} ${text.slice(0, 160)}`;
    if (request.template === "scopes/:scopeId/oauth/x/start") {
      // X is not configured here: a redirect to the error page for everyone, naming no scope or account.
      assert.deepEqual([response.status(), response.headers().location], [302, `${app.base}/login/error?reason=unavailable`], label);
      continue;
    }
    assert.deepEqual([response.status(), JSON.parse(text).code], [status, code], label);
    assert.doesNotMatch(text, /private/i, label);
  }
  assert.deepEqual(await fingerprint(), before, `${person}: a refused request changed stored data`);
  return list.length;
}

test("known Personal record ids open nothing for a colleague, in any scope, through the API or a page", async () => {
  const records = { post: app.ids.posts.cleoPrivate, account: app.ids.accounts.cleoPrivate, report: app.ids.snapshots.cleoReport, user: app.ids.users.cleo };
  // The same reads work for their owner, so the refusals below are about access and not about bad ids.
  const cleo = await app.as("cleo");
  for (const request of requests(S("cleoPersonal"), records).filter((item) => item.method === "GET" && item.template.startsWith("scopes/") && !item.template.includes("oauth"))) assert.equal((await send(cleo.context, request)).status(), 200, request.path);
  await cleo.context.close();
  for (const person of ["alice", "bo"]) {
    const { page, context } = await app.as(person);
    assert.ok(await refused(context, person, S("cleoPersonal"), records, 403, "FORBIDDEN_SCOPE") >= ROUTES.length);
    // Inside a workspace the person manages, a foreign id reads as not found.
    assert.ok(await refused(context, person, S("northwind"), records, 404, "NOT_FOUND") > 12);
    for (const path of [app.scope("cleoPersonal"), app.scope("cleoPersonal", "posts"), `${app.scope("cleoPersonal", "posts")}/${records.post}`, `${app.scope("northwind", "posts")}/${records.post}`, app.scope("cleoPersonal", "audience"), app.scope("cleoPersonal", "accounts"), app.scope("cleoPersonal", "analyst"), app.scope("cleoPersonal", "settings"), `${app.scope("northwind", "audience")}?accountId=${records.account}`]) {
      await open(page, path);
      assert.match(await content(page), /Not available/, path);
      assert.doesNotMatch(await page.locator("body").innerText(), /cleo_private|cleo-private|private report/, path);
    }
    await context.close();
  }
});

test("a slow answer never lands under another scope's name", async () => {
  const { page, context } = await app.as("alice");
  // The patterns do match their own scopes, so their absence below means something.
  await open(page, app.scope("northwind", "posts"));
  assert.match(await content(page), NORTHWIND);
  await open(page, app.scope("harbor", "posts"));
  assert.match(await content(page), HARBOR);
  await slow("northwind", 1500);
  try {
    // While Northwind loads, its frame shows no Harbor data.
    await page.goto(app.scope("northwind", "posts"), { waitUntil: "commit" });
    await page.locator("main .skeleton").first().waitFor();
    assert.equal(await scopeLabel(page), "Northwind Studio");
    assert.doesNotMatch(await content(page), HARBOR);
    // Leave before it answers.
    await page.goto(app.scope("harbor", "posts"));
    await ready(page);
    await page.waitForTimeout(2500);
    assert.equal(await scopeLabel(page), "Harbor Labs");
    assert.doesNotMatch(await content(page), NORTHWIND);
    // Two quick choices from the menu: the last one wins, name and data together.
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("link", { name: /Northwind Studio/ }).click({ noWaitAfter: true });
    await page.waitForURL(`**${app.scope("northwind", "posts")}`, { waitUntil: "commit" });
    await page.goto(app.scope("alicePersonal", "posts"));
    await ready(page);
    await page.waitForTimeout(2500);
    assert.match(await page.getByRole("button", { name: /^Workspace:/ }).innerText(), /private to you/);
    assert.doesNotMatch(await content(page), NORTHWIND);
    assert.match(await content(page), /alice-private-draft/);
  } finally { await slow("northwind", 0); }
  await context.close();
});

test("a slow form answer does not pull the reader back or write to the scope they moved to", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "accounts"));
  const card = page.getByRole("region", { name: "@field_notes" });
  await card.getByText("Add a post", { exact: true }).click();
  await card.getByLabel("Link or text").fill("slow-one");
  await slow("northwind", 1500);
  try {
    let released = 0;
    // The next page is slower than the answer, so the answer arrives while the old page is still on screen.
    await page.route(`**${app.scope("harbor", "accounts")}`, async (route) => { await new Promise((resolve) => setTimeout(resolve, 3000)); released = Date.now(); await route.continue(); });
    const answered = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/posts")).then((response) => ({ status: response.status(), at: Date.now() }));
    await card.getByRole("button", { name: "Add post" }).click();
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("link", { name: /Harbor Labs/ }).click();
    const answer = await answered;
    assert.equal(answer.status, 201);
    await page.waitForURL(`**${app.scope("harbor", "accounts")}`);
    await ready(page);
    await page.waitForTimeout(2500);
    assert.ok(answer.at < released, "the answer came after the reader had left");
    assert.ok(page.url().endsWith(app.scope("harbor", "accounts")));
    assert.equal(await scopeLabel(page), "Harbor Labs");
  } finally { await slow("northwind", 0); }
  const names = async (key) => JSON.stringify(await (await context.request.get(`/api/v1/scopes/${S(key)}/analytics/posts`)).json());
  assert.match(await names("northwind"), /slow-one/);
  assert.doesNotMatch(await names("harbor"), /slow-one/);
  await context.close();
});

test("tabs act on their own scope", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("blank", "accounts"));
  const other = await context.newPage();
  await open(other, app.scope("harbor", "accounts"));
  await page.bringToFront();
  await page.getByLabel("Handle").fill("tab_one");
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await page.getByRole("region", { name: "@tab_one" }).waitFor();
  await other.reload();
  await ready(other);
  assert.equal(await scopeLabel(other), "Harbor Labs");
  assert.doesNotMatch(await content(other), /tab_one/);
  assert.equal(await scopeLabel(page), "Blank Room");
  await other.getByLabel("Handle").fill("tab_two");
  await other.getByRole("button", { name: "Add account", exact: true }).click();
  await other.getByRole("region", { name: "@tab_two" }).waitFor();
  await page.reload();
  await ready(page);
  assert.match(await content(page), /@tab_one/);
  assert.doesNotMatch(await content(page), /tab_two/);
  await context.close();
});

test("an export holds one scope, says which, and is not stored by the browser", async () => {
  const { page, context } = await app.as("cleo");
  const all = {};
  for (const key of ["northwind", "harbor", "cleoPersonal"]) {
    await open(page, app.scope(key, "settings"));
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download export" }).click()]);
    assert.match(download.suggestedFilename(), new RegExp(`^irl-export-${S(key)}-\\d{4}-\\d{2}-\\d{2}\\.json$`));
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(body.scopeId, S(key));
    all[key] = new Set(body.posts.map((post) => post.postId));
  }
  assert.ok(all.northwind.has(app.ids.posts.gap) && all.harbor.has(app.ids.posts.harbor0) && all.cleoPersonal.has(app.ids.posts.cleoPrivate));
  const every = Object.values(all).flatMap((ids) => [...ids]);
  assert.equal(new Set(every).size, every.length);
  // The spreadsheets hold the same workspace's rows and nothing else.
  await open(page, app.scope("harbor", "settings"));
  for (const [name, file] of [["Posts (CSV)", "posts"], ["Readings (CSV)", "readings"]]) {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name, exact: true }).click()]);
    assert.match(download.suggestedFilename(), new RegExp(`^irl-${file}-${S("harbor")}-\\d{4}-\\d{2}-\\d{2}\\.csv$`));
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    assert.ok(text.includes(app.ids.posts.harbor0));
    for (const id of [...all.northwind, ...all.cleoPersonal]) assert.ok(!text.includes(id), id);
  }
  for (const path of [`/api/v1/scopes/${S("northwind")}/export`, `/api/v1/scopes/${S("northwind")}/overview`, app.scope("northwind")]) assert.match((await context.request.get(path)).headers()["cache-control"], /no-store/, path);
  await context.close();
});

test("signing in as someone else in the same browser leaves nothing of the first person", async () => {
  const { page, context } = await app.as("cleo");
  await open(page, `${app.scope("cleoPersonal", "posts")}/${app.ids.posts.cleoPrivate}`);
  assert.match(await content(page), /cleo-private-draft/);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/login");
  await page.goBack();
  await page.getByText("Sign in to continue").waitFor();
  await page.goto("/api/v1/fixture/login?as=alice");
  await page.waitForURL("**/scopes");
  const visited = [];
  for (let index = 0; index < 4; index += 1) {
    await page.goBack({ timeout: 5000 }).catch(() => null);
    await ready(page);
    visited.push(page.url());
    assert.doesNotMatch(await page.locator("body").innerText(), /cleo-private-draft|cleo_private/, page.url());
  }
  assert.ok(visited.some((url) => url.includes(app.ids.posts.cleoPrivate)), visited.join(" "));
  await context.close();
});

test("a page the browser kept in memory is hidden when stored and asked for again when restored", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind"));
  // Playwright starts Chromium without the back/forward cache, so its two events are sent by hand.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#content")).visibility), "hidden");
  await Promise.all([page.waitForEvent("load"), page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); })]);
  await ready(page);
  assert.ok(await page.locator("#content").isVisible());
  await context.close();
});

test("without the scope list, a scoped page shows no unnamed figures", async () => {
  const { page, context } = await app.as("alice");
  await fetch(`${app.api}/fixture/scope-list?fail=true`, { method: "POST" });
  try {
    await open(page, app.scope("northwind"));
    const text = await page.locator("body").innerText();
    assert.match(text, /The service did not answer/);
    assert.doesNotMatch(text, NORTHWIND);
  } finally { await fetch(`${app.api}/fixture/scope-list?fail=false`, { method: "POST" }); }
  await context.close();
});

test("a removed member loses open pages, cached details, exports and the API at once", async () => {
  const member = await app.as("dana");
  const { page, context } = member;
  const detail = `${app.scope("northwind", "posts")}/${app.ids.posts.northwind2}`;
  await open(page, detail);
  assert.match(await content(page), /typical earlier post/);
  await open(page, app.scope("northwind", "accounts"));
  const refresh = page.getByRole("button", { name: "Refresh now: @northwind", exact: true });
  await refresh.waitFor();

  const owner = await app.as("alice");
  await open(owner.page, app.scope("northwind", "settings"));
  await owner.page.getByRole("button", { name: "Remove member: dana@example.com" }).click();
  await owner.page.getByRole("button", { name: "Yes, remove member" }).click();
  await owner.page.getByText("dana@example.com", { exact: true }).waitFor({ state: "detached" });
  await owner.context.close();

  // The button still on the open page is refused by the server, and the page then drops what it showed.
  await refresh.click();
  await page.getByRole("heading", { name: "Not available", exact: true }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /@northwind|Northwind Studio/);
  await page.goBack();
  await ready(page);
  assert.match(await content(page), /Not available/);
  assert.doesNotMatch(await page.locator("body").innerText(), /Northwind Studio|typical earlier post/);
  await page.getByRole("button", { name: /Choose a workspace/ }).click();
  assert.equal(await page.getByRole("link", { name: /Northwind/ }).count(), 0);
  await refused(context, "dana", S("northwind"), { post: app.ids.posts.northwind2, account: app.ids.accounts.northwind, report: app.ids.snapshots.cleoReport, user: app.ids.users.cleo }, 403, "FORBIDDEN_SCOPE");
  await context.close();
});
