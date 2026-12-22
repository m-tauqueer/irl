import assert from "node:assert/strict";
import test from "node:test";
import { axe, content, launch, open, shot } from "./helpers.mjs";

// P07.S03.T01 and T03: an installation without an AI provider, using the production runtime.
let app;
test.before(async () => { app = await launch("irl_fixture_analyst_off", { ai: "off" }); });
test.after(() => app?.close());

test("without a provider the analyst says so, offers nothing to press, and every figure still works", async () => {
  const { page, context } = await app.as("alice");
  await open(page, `${app.scope("northwind", "posts")}/${app.ids.posts.corrected}`);
  assert.match(await content(page), /Likes\s+260/);
  await page.getByRole("link", { name: "Ask AI Analyst" }).click();
  await page.waitForURL(/analyst\?postId=/);
  await open(page, page.url());
  const text = await content(page);
  assert.match(text, /AI reports are off[\s\S]*This installation has no AI provider set up\. All other pages work without it\. Nothing is sent to a model\./);
  assert.equal(await page.getByRole("button", { name: /Request|Try again/ }).count(), 0);
  await axe(page, "analyst off");
  await shot(page, "analyst-no-provider");
  await page.getByRole("link", { name: "Back to the post" }).click();
  await page.waitForURL(/\/posts\//);
  const refused = await context.request.post(`/api/v1/scopes/${app.ids.scopes.northwind}/reports`, { headers: { origin: app.base }, data: { postId: app.ids.posts.corrected, requestIdentity: "direct" } });
  assert.deepEqual([refused.status(), (await refused.json()).code], [409, "CAPABILITY_UNAVAILABLE"]);
  await context.close();
});
