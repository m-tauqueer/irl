import assert from "node:assert/strict";
import test from "node:test";
import { SIZES, axe, launch, noSidewaysScroll, open, ready, scopeLabel, shot } from "./helpers.mjs";

let app;
test.before(async () => { app = await launch("irl_fixture_shell"); });
test.after(() => app?.close());

test("the primitive gallery passes axe in both themes and every control shows focus", async () => {
  const { page, context } = await app.as("alice");
  await open(page, "/gallery");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.locator(".topbar").getByRole("button", { name: "Use dark theme" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
    await axe(page, `gallery ${theme}`);
    await shot(page, `gallery-${theme}`);
  }
  await page.reload();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip to content");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "content");
  const seen = new Set();
  for (let index = 0; index < 24; index += 1) {
    await page.keyboard.press("Tab");
    const focus = await page.evaluate(() => {
      const element = document.activeElement;
      const style = getComputedStyle(element);
      return { tag: element.tagName, name: element.textContent || element.getAttribute("aria-label") || element.tagName, outline: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
    });
    if (focus.tag === "BODY") break;
    seen.add(focus.name);
    assert.ok(focus.outline !== "none" && focus.width >= 2, `${focus.name} has no visible focus`);
  }
  for (const name of ["Primary", "Default", "Danger", "Quiet", "Link"]) assert.ok(seen.has(name), `${name} is not reachable by keyboard`);
  assert.ok(!seen.has("Disabled"));
  await context.close();
});

for (const size of ["narrow", "tablet", "desktop"]) {
  test(`scope and section routes hold at ${size} width: switch, refresh, Back and Forward`, async () => {
    const { page, context } = await app.as("alice", { viewport: SIZES[size] });
    await open(page, app.scope("northwind"));
    const nav = page.getByRole("navigation", { name: /^Main/ }).filter({ visible: true });
    assert.equal(await nav.count(), 1);
    assert.deepEqual(await nav.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("aria-label") ?? link.textContent)), ["Overview", "Posts", "Audience", "AI Analyst", "Accounts", ...(size === "desktop" ? ["Settings"] : [])]);
    for (const [name, section] of [["Posts", "posts"], ["Audience", "audience"], ["AI Analyst", "analyst"], ["Accounts", "accounts"]]) {
      await nav.getByRole("link", { name }).click();
      await page.waitForURL(`**${app.scope("northwind", section)}`);
      await ready(page);
      assert.equal(await nav.locator("[aria-current=page]").count(), 1);
      assert.match(await nav.locator("[aria-current=page]").evaluate((link) => link.getAttribute("href")), new RegExp(`/${section}$`));
      assert.equal(await scopeLabel(page), "Northwind Studio");
      assert.ok(await page.locator(".scope-name").isVisible());
      await noSidewaysScroll(page, `${section} ${size}`);
    }
    // Switching keeps the section and changes the scope in the address.
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await axe(page, `open scope menu ${size}`);
    await shot(page, `scope-menu-${size}`);
    await page.getByRole("link", { name: /Harbor Labs/ }).click();
    await page.waitForURL(`**${app.scope("harbor", "accounts")}`);
    await ready(page);
    assert.equal(await scopeLabel(page), "Harbor Labs");
    await page.reload();
    await ready(page);
    assert.equal(await scopeLabel(page), "Harbor Labs");
    await page.goBack();
    await ready(page);
    assert.equal(await scopeLabel(page), "Northwind Studio");
    assert.ok(page.url().endsWith(app.scope("northwind", "accounts")));
    await page.goForward();
    await ready(page);
    assert.equal(await scopeLabel(page), "Harbor Labs");
    // Personal and settings through the menus.
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("link", { name: /^Personal/ }).click();
    await page.waitForURL(`**${app.scope("alicePersonal", "accounts")}`);
    await ready(page);
    assert.match(await page.getByRole("button", { name: /^Workspace:/ }).innerText(), /private to you/);
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("link", { name: /^Settings for/ }).click();
    await page.waitForURL(`**${app.scope("alicePersonal", "settings")}`);
    await ready(page);
    await context.close();
  });
}

test("two tabs hold two scopes, and the menus work from the keyboard", async () => {
  const { page, context } = await app.as("alice");
  await open(page, app.scope("northwind", "posts"));
  const second = await context.newPage();
  await open(second, app.scope("harbor", "posts"));
  await page.reload();
  await ready(page);
  assert.equal(await scopeLabel(page), "Northwind Studio");
  assert.equal(await scopeLabel(second), "Harbor Labs");
  const button = page.getByRole("button", { name: /^Workspace:/ });
  await button.focus();
  await page.keyboard.press("Enter");
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Tab");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /Personal/);
  await page.keyboard.press("Escape");
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  assert.ok(await button.evaluate((element) => element === document.activeElement));
  // The theme and the narrow sidebar survive a new page.
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await page.getByRole("button", { name: "Show or hide menu labels" }).click();
  await open(page, app.scope("harbor", "accounts"));
  assert.ok(await page.evaluate(() => document.documentElement.className.includes("dark") && document.documentElement.className.includes("side-collapsed")));
  assert.ok(await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Posts" }).isVisible());
  await context.close();
});

test("a new workspace opens with its own address; sign-out ends the session", async () => {
  const { page, context } = await app.as("bo");
  await page.getByLabel("Name").fill("Bo Test Room");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL("**/overview");
  await ready(page);
  assert.equal(await scopeLabel(page), "Bo Test Room");
  const url = page.url();
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/login");
  await open(page, url);
  assert.match(await page.locator("main").innerText(), /Sign in to continue/);
  assert.doesNotMatch(await page.locator("body").innerText(), /Bo Test Room/);
  await context.close();
});

test("sign-in pages and the public error read well without a session", async () => {
  const context = await app.browser.newContext({ baseURL: app.base, viewport: SIZES.narrow });
  const page = await context.newPage();
  for (const [path, text] of [["/login", /Continue with Google/], ["/login/error?reason=domain", /approved company domain/], ["/invites/not-a-real-token", /cannot be used/], ["/scopes", /Sign in to continue/]]) {
    await open(page, path);
    assert.match(await page.locator("main").innerText(), text);
    await axe(page, path);
    await noSidewaysScroll(page, path);
  }
  await open(page, "/login");
  await shot(page, "login-narrow");
  await context.close();
});

test("settings follow the role, and a destructive action asks first", async () => {
  const seen = {};
  for (const person of ["alice", "bo", "cleo"]) {
    const { page, context } = await app.as(person);
    await open(page, app.scope("northwind", "settings"));
    await axe(page, `settings ${person}`);
    seen[person] = await page.locator("#content").getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent));
    if (person === "alice") {
      await shot(page, "settings-owner-desktop");
      const remove = page.getByRole("button", { name: "Remove member: dana@example.com" });
      await remove.click();
      const yes = page.getByRole("button", { name: "Yes, remove member" });
      assert.ok(await yes.evaluate((element) => element === document.activeElement));
      assert.match(await yes.evaluate((element) => document.getElementById(element.getAttribute("aria-describedby")).textContent), /dana@example.com loses access/);
      await axe(page, "confirm step");
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Remove member: dana@example.com");
      await page.getByRole("button", { name: "Transfer ownership: bo@example.com" }).click();
      assert.match(await page.locator("#content").innerText(), /you become an admin/);
    }
    await context.close();
  }
  assert.deepEqual(seen.alice, ["Remove member: bo@example.com", "Transfer ownership: bo@example.com", "Remove member: cleo@example.com", "Transfer ownership: cleo@example.com", "Remove member: dana@example.com", "Transfer ownership: dana@example.com", "Create invitation", "Erase workspace"]);
  assert.deepEqual(seen.bo, ["Remove member: cleo@example.com", "Remove member: dana@example.com", "Create invitation", "Leave workspace"]);
  assert.deepEqual(seen.cleo, ["Leave workspace"]);
});
