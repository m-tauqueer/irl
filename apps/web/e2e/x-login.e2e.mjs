import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, launch, noSidewaysScroll, open } from "./helpers.mjs";

// From a saved X login to a verified account, on an identity check that answers from this machine.
let app;
test.before(async () => { app = await launch("irl_fixture_x_login", { x: "on" }); await fetch(`${app.api}/fixture/x-allowance`, { method: "POST" }); });
test.after(() => app?.close());
const card = (page, handle) => page.getByRole("region", { name: handle, exact: true });
const login = async (person, scope, accountId, profile) => assert.equal((await fetch(`${app.api}/fixture/x-login?as=${person}&scope=${app.ids.scopes[scope]}&account=${accountId}&profile=${profile}`, { method: "POST" })).status, 201);
const add = async (page, handle) => {
  await page.getByLabel("Handle").fill(handle);
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await card(page, `@${handle}`).waitFor();
  return (await (await page.context().request.get(`/api/v1/scopes/${app.ids.scopes.blank}/accounts`)).json()).find((item) => item.displayHandle === handle).accountId;
};
const check = async (page, handle) => {
  await card(page, handle).getByRole("button", { name: `Check this login: ${handle}` }).click();
  await card(page, handle).getByRole("button", { name: "Yes, check this login" }).click();
};

test("a saved login is checked once, posts can be matched, and a second row for the profile is decided by a person", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("blank", "accounts"));
  const first = await add(page, "desk_one");
  assert.match(await card(page, "@desk_one").getByRole("link", { name: /^Connect X\s*: @desk_one$/ }).getAttribute("href"), new RegExp(`oauth/x/start\\?accountId=${first}$`));
  assert.equal((await context.request.post(`/api/v1/scopes/${app.ids.scopes.blank}/accounts/${first}/posts`, { headers: { origin: app.base }, data: { dedupKey: "first-note" } })).status(), 201);
  await login("alice", "blank", first, 700);
  await open(page, app.scope("blank", "accounts"));
  await card(page, "@desk_one").locator(".badge", { hasText: "Login saved, not verified" }).waitFor();
  await card(page, "@desk_one").getByText("Match posts you entered by hand").click();
  await page.getByLabel("X address of “first-note”").fill("not an address");
  await axe(page, "accounts with a login to check");
  await page.setViewportSize(SIZES.reflow);
  await noSidewaysScroll(page, "accounts with a login to check");
  await page.setViewportSize(SIZES.desktop);
  await check(page, "@desk_one");
  await card(page, "@desk_one").getByText("Only your own five newest posts can be").waitFor();
  await page.getByLabel("X address of “first-note”").fill("https://x.com/profile_700/status/9001?s=20");
  await check(page, "@desk_one");
  await card(page, "@profile_700").getByText("verified profile", { exact: false }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: /Check this login/ }).count(), 0);
  const posts = await (await context.request.get(`/api/v1/scopes/${app.ids.scopes.blank}/posts`)).json();
  assert.deepEqual(posts.map((post) => [post.title, post.onPlatform]), [["first-note", true]]);

  const second = await add(page, "desk_two");
  await login("alice", "blank", second, 700);
  await open(page, app.scope("blank", "accounts"));
  await check(page, "@desk_two");
  const question = page.locator("section.card", { has: page.getByRole("heading", { name: "Two accounts, one profile" }) });
  await question.waitFor();
  assert.match(await question.innerText(), /saved on @desk_two belongs to the profile that @profile_700 already has/);
  assert.equal(await page.getByRole("button", { name: /Check this login/ }).count(), 0);
  await axe(page, "accounts with an open question");
  await page.getByRole("button", { name: "Keep separate: @desk_two" }).click();
  await question.waitFor({ state: "detached" });
  await card(page, "@desk_two").getByRole("link", { name: /^Connect X\s*: @desk_two$/ }).waitFor();
  await context.close();
});

test("a verified account that lost its connection takes only its own profile back; members cannot check", async () => {
  const { page, context } = await app.as("bo");
  await open(page, app.scope("northwind", "accounts"));
  await card(page, "@northwind_archive").getByRole("link", { name: /^Connect X again\s*: @northwind_archive$/ }).waitFor();
  await login("bo", "northwind", app.ids.accounts.archive, 800);
  const member = await app.as("cleo");
  await open(member.page, app.scope("northwind", "accounts"));
  assert.equal(await member.page.getByRole("button", { name: /Check this login/ }).count(), 0);
  const refused = await member.context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts.archive}/verify`, { headers: { origin: app.base }, data: {} });
  assert.deepEqual([refused.status(), (await refused.json()).code], [403, "INSUFFICIENT_ROLE"]);
  await member.context.close();
  await open(page, app.scope("northwind", "accounts"));
  await card(page, "@northwind_archive").locator(".badge", { hasText: "Login saved, not checked" }).waitFor();
  await check(page, "@northwind_archive");
  await card(page, "@northwind_archive").getByText("belongs to a profile that cannot be connected here").waitFor();
  await open(page, app.scope("northwind", "accounts"));
  await card(page, "@northwind_archive").locator(".badge", { hasText: "Disconnected" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Check this login/ }).count(), 0);
  await context.close();
});
