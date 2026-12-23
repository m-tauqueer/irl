import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, launch, noSidewaysScroll, open, ready, shot } from "./helpers.mjs";

// P08.S02.T02: erasing a workspace and Personal data through the screens.
let app;
test.before(async () => { app = await launch("irl_fixture_erasure"); });
test.after(() => app?.close());
const S = (key) => app.ids.scopes[key];
const post = (context, path, data = {}) => context.request.post(`/api/v1${path}`, { headers: { origin: app.base }, data });

test("an owner sees what goes, types the name, and the workspace is gone for everyone; others get no button", async () => {
  for (const person of ["bo", "cleo"]) {
    const { page, context } = await app.as(person);
    await open(page, app.scope("northwind", "settings"));
    assert.equal(await page.getByRole("button", { name: /Erase/ }).count(), 0, person);
    assert.equal((await (await post(context, `/scopes/${S("northwind")}/erasure`)).json()).code, "INSUFFICIENT_ROLE");
    await context.close();
  }
  const member = await app.as("cleo");
  await open(member.page, app.scope("northwind", "posts"));
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "settings"));
  const start = page.getByRole("button", { name: "Erase workspace" });
  await start.click();
  const heading = page.getByRole("heading", { name: "This cannot be undone" });
  await heading.waitFor();
  assert.equal(await heading.evaluate((element) => element === document.activeElement), true);
  const card = page.getByRole("region", { name: "Erase this workspace" }).or(page.locator("section.card", { hasText: "This cannot be undone" })).first();
  assert.match(await card.innerText(), /\d+ accounts?, \d+ posts?, [\d,]+ readings?, \d+ reports? will be erased\.[\s\S]*members? will lose access at once/);
  for (const [name, size] of Object.entries(SIZES)) for (const colorScheme of ["light", "dark"]) {
    await page.setViewportSize(size);
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
    // Every button on the page is a full target, wherever the page is scrolled to.
    const small = await page.locator("#content .btn").evaluateAll((buttons) => buttons.map((button) => ({ name: button.textContent, box: button.getBoundingClientRect() })).filter(({ box }) => box.height > 0 && (box.height < 44 || box.width < 44)).map((item) => item.name));
    assert.deepEqual(small, [], `erase ${name}: buttons under 44px`);
    // A resize keeps the old scroll position, which can leave an unrelated button half under the sticky bar.
    await heading.evaluate((element) => element.scrollIntoView());
    await axe(page, `erase ${name} ${colorScheme}`);
    await noSidewaysScroll(page, `erase ${name}`);
    await shot(page, `erase-${name}-${colorScheme}`);
  }
  await page.setViewportSize(SIZES.desktop);

  // Cancel closes the question and gives the focus back.
  await page.getByRole("button", { name: "Cancel" }).click();
  await start.waitFor();
  assert.equal(await start.evaluate((element) => element === document.activeElement), true);
  await start.click();
  await page.getByLabel("Type Northwind Studio to confirm").fill("northwind");
  await page.getByRole("button", { name: "Erase for good" }).click();
  await page.getByText("That does not match. Nothing was erased.").first().waitFor();
  assert.equal((await context.request.get(`/api/v1/scopes/${S("northwind")}`)).status(), 200);
  await page.getByLabel("Type Northwind Studio to confirm").fill("Northwind Studio");
  await page.getByRole("button", { name: "Erase for good" }).click();
  await page.waitForURL("**/erased");
  assert.match(await page.locator("main").innerText(), /gone for every member[\s\S]*Backups made earlier still hold the data/);
  await axe(page, "erased");
  assert.equal((await context.request.get(`/api/v1/scopes/${S("northwind")}`)).status(), 403);
  assert.equal((await context.request.get(`/api/v1/scopes/${S("harbor")}`)).status(), 200);
  // A page that was open elsewhere shows nothing more.
  await member.page.reload();
  await ready(member.page);
  assert.match(await member.page.locator("#content").innerText(), /Not available/);
  await member.context.close();
  await context.close();
});

test("Personal data goes; the sign-in goes too once no workspace needs it, and signing in again starts empty", async () => {
  const { page, context } = await app.as("cleo");
  await open(page, app.scope("cleoPersonal", "settings"));
  await page.getByRole("button", { name: "Erase Personal data" }).click();
  await page.getByText(/Your sign-in stays/).waitFor();
  await page.getByLabel("Type Personal to confirm").fill("Personal");
  await page.getByRole("button", { name: "Erase for good" }).click();
  await page.waitForURL("**/erased?signIn=KEPT");
  const scopes = await (await context.request.get("/api/v1/scopes")).json();
  const personal = scopes.find((scope) => scope.kind === "PERSONAL");
  assert.notEqual(personal.scopeId, S("cleoPersonal"));
  assert.deepEqual((await (await context.request.get(`/api/v1/scopes/${personal.scopeId}/accounts`)).json()), []);
  for (const scope of scopes.filter((item) => item.kind === "WORKSPACE")) assert.equal((await post(context, `/workspaces/${scope.scopeId}/leave`)).status(), 201);
  await open(page, `/scopes/${personal.scopeId}/settings`);
  await page.getByRole("button", { name: "Erase Personal data" }).click();
  await page.getByText(/Your email address and Google id go too/).waitFor();
  await page.getByLabel("Type Personal to confirm").fill("Personal");
  await page.getByRole("button", { name: "Erase for good" }).click();
  await page.waitForURL("**/erased?signIn=REMOVED");
  assert.match(await page.locator("main").innerText(), /you are signed out/);
  assert.equal((await context.request.get("/api/v1/scopes")).status(), 401);
  await context.close();
});
