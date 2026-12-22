import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SIZES, axe, content, launch, noSidewaysScroll, open, shot } from "./helpers.mjs";

// Uploading X's own file (decision 0027). Every value here is invented.
let app;
const directory = mkdtempSync(join(tmpdir(), "irl-upload-"));
test.before(async () => { app = await launch("irl_fixture_upload"); });
test.after(() => app?.close());

const HOUR = 3_600_000;
const HEADER = "Post id,Date,Post text,Post Link,Impressions,Likes,Engagements,Bookmarks,Shares,New follows,Replies,Reposts,Profile visits,Detail Expands,URL Clicks,Hashtag Clicks,Permalink Clicks";
const xId = (at) => String(((BigInt(at) - 1288834974657n) << 22n) + 5n);
const day = (at) => { const [week, date, month, year] = new Date(at).toUTCString().replace(",", "").split(" "); return `"${week}, ${month} ${Number(date)}, ${year}"`; };
const row = (at, { likes = "10", text = "An invented post", handle = "field_notes" } = {}) => `${xId(at)},${day(at)},"${text}",https://x.com/${handle}/status/${xId(at)},1500,${likes},15,1,0,0,2,3,4,5,0,0,0`;
/** A real file on disk, so the browser reports its own date. */
function save(name, text, downloaded) {
  const path = join(directory, name);
  writeFileSync(path, text);
  utimesSync(path, new Date(downloaded), new Date(downloaded));
  return path;
}
const now = Math.floor(Date.now() / 1000) * 1000;
const posts = [now - 200 * 24 * HOUR, now - 50 * HOUR, now - 30 * HOUR];
const first = () => save("first.csv", [HEADER, row(posts[0]), row(posts[1], { text: "<img src=x onerror=alert(1)> launch" }), row(posts[2], { likes: "", text: "@friend thanks" })].join("\n"), now - 2 * HOUR);
const panel = (page) => page.locator("#upload");
async function accounts(person, options) {
  const opened = await app.as(person, options);
  await open(opened.page, app.scope("northwind", "accounts"));
  return opened;
}
const choose = (page, label = "@field_notes") => panel(page).getByLabel("Account").first().selectOption({ label });

test("an X file is recognised, dated, previewed and imported; a second upload finds nothing new", async () => {
  const { page, context } = await accounts("bo", { timezoneId: "Asia/Kolkata" });
  page.on("dialog", () => assert.fail("text from the file ran as code"));
  await choose(page);
  await page.getByLabel("Downloaded file", { exact: true }).setInputFiles(first());
  await page.getByRole("heading", { name: "What this file is" }).waitFor();
  const text = await panel(page).innerText();
  assert.match(text, /X post list[\s\S]*@field_notes/);
  // The date comes from the file, in the reader's own zone, and nothing is previewed until it is confirmed.
  const local = new Date(now - 2 * HOUR + 5.5 * HOUR).toISOString().slice(0, 19);
  assert.equal((await page.getByLabel("When did you download this file?").inputValue()).slice(0, 16), local.slice(0, 16));
  assert.match(text, /Asia\/(Kolkata|Calcutta)/);
  assert.equal(await page.getByRole("heading", { name: /^Preview for/ }).count(), 0);

  // A time before the newest post cannot be right.
  await page.getByLabel("When did you download this file?").fill(new Date(now - 40 * HOUR).toISOString().slice(0, 19));
  await page.getByRole("button", { name: "Confirm the date and preview" }).click();
  await page.getByText(/cannot have been downloaded before that/).waitFor();
  await page.getByLabel("When did you download this file?").fill(local);
  await page.getByRole("button", { name: "Confirm the date and preview" }).click();
  await page.getByRole("heading", { name: "Preview for @field_notes" }).waitFor();
  const shown = await panel(page).innerText();
  assert.match(shown, /New posts\s+2[\s\S]*New readings\s+2[\s\S]*Left out\s+1/);
  assert.match(shown, /1 post was published before .* when this account's tracking begins/);
  assert.match(shown, /<img src=x onerror=alert\(1\)> launch/);
  assert.match(shown, /does not say whether these counts stop[\s\S]*1 text begins with @/);
  assert.match(shown, /missing/);
  assert.doesNotMatch(shown, /observation/i);
  await axe(page, "upload preview");
  await shot(page, "upload-preview-desktop");
  await page.getByRole("button", { name: "Import 2 readings and leave out 1 row" }).click();
  await page.getByText("Imported 2 readings and 2 new posts.").waitFor();
  await page.getByRole("link", { name: "See the posts" }).click();
  await page.waitForURL("**/posts?**");
  await page.getByText(/onerror=alert\(1\)> launch/).first().waitFor();
  assert.match(await content(page), /@friend thanks/);

  await open(page, app.scope("northwind", "accounts"));
  await choose(page);
  await page.getByLabel("Downloaded file", { exact: true }).setInputFiles(join(directory, "first.csv"));
  await page.getByRole("button", { name: "Confirm the date and preview" }).click();
  await page.getByText("There is nothing new to import.").waitFor();
  assert.match(await panel(page).innerText(), /Already stored\s+2/);
  // The same moment with another value is named row by row.
  await page.getByLabel("Downloaded file", { exact: true }).setInputFiles(save("changed.csv", [HEADER, row(posts[1], { likes: "11" })].join("\n"), now - 2 * HOUR));
  await page.getByRole("button", { name: "Confirm the date and preview" }).click();
  await page.getByText("Row 2: likes is 10 in irl and 11 in the file").waitFor();
  assert.equal(await page.getByRole("button", { name: /^Import \d/ }).count(), 0);
  await context.close();
});

test("wrong, foreign and unknown files are refused in plain words, and a stale answer is dropped", async () => {
  const { page, context } = await accounts("alice");
  await choose(page);
  const file = page.getByLabel("Downloaded file", { exact: true });
  await file.setInputFiles(save("other.csv", [HEADER, row(posts[1], { handle: "someone_else" })].join("\n"), now));
  await page.getByText(/belongs to “someone_else”, not to the chosen account/).waitFor();
  await file.setInputFiles(save("list.csv", "name,amount\na,1", now));
  await page.getByText(/not one irl knows. It contains “name, amount”/).waitFor();
  await file.setInputFiles(save("own.csv", "post_id,observed_at,observation_key,likes,replies,reposts,impressions\n", now));
  await page.getByText(/irl's own CSV format/).waitFor();
  await file.setInputFiles(save("big.csv", "x".repeat(5 * 1024 * 1024 + 1), now));
  await page.getByText(/larger than 5 MB/).waitFor();
  assert.equal(await page.getByRole("heading", { name: "What this file is" }).count(), 0);
  // The server enforces the same limit, and asks for a login and a role first.
  const url = `/api/v1/scopes/${app.ids.scopes.northwind}/accounts/${app.ids.accounts.fieldNotes}/export-files/inspect`;
  const headers = { origin: app.base, "content-type": "application/octet-stream" };
  const big = await context.request.post(url, { headers, data: Buffer.alloc(5 * 1024 * 1024 + 1, 65) });
  assert.deepEqual([big.status(), (await big.json()).reason], [422, "TOO_LARGE"]);
  const other = await context.request.post(url, { headers: { ...headers, origin: "https://evil.example" }, data: Buffer.from("x") });
  assert.equal(other.status(), 403);
  const undated = await context.request.post(url.replace("inspect", "preview"), { headers, data: Buffer.from([HEADER, row(posts[1])].join("\n")) });
  assert.deepEqual([undated.status(), (await undated.json()).code], [400, "VALIDATION_ERROR"]);
  const member = await app.as("cleo");
  const denied = await member.context.request.post(url, { headers, data: Buffer.from([HEADER, row(posts[1])].join("\n")) });
  assert.deepEqual([denied.status(), (await denied.json()).code], [403, "INSUFFICIENT_ROLE"]);
  await open(member.page, app.scope("northwind", "accounts"));
  assert.equal(await panel(member.page).count(), 0);
  await member.context.close();
  // Choosing another account checks the chosen file again.
  await file.setInputFiles(save("good.csv", [HEADER, row(posts[1])].join("\n"), now));
  await page.getByRole("heading", { name: "What this file is" }).waitFor();
  await choose(page, "@northwind");
  await page.getByText(/belongs to “field_notes”/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Confirm the date and preview" }).count(), 0);
  await context.close();
});

test("on a phone the whole path works with the keyboard and by dropping a file", async () => {
  const { page, context } = await accounts("alice", { viewport: SIZES.narrow });
  await choose(page);
  const text = [HEADER, row(now - 28 * HOUR, { text: "A phone post" })].join("\n");
  const transfer = await page.evaluateHandle(([body, at]) => { const data = new DataTransfer(); data.items.add(new File([body], "dropped.csv", { type: "text/csv", lastModified: at })); return data; }, [text, now - HOUR]);
  await page.dispatchEvent(".drop", "drop", { dataTransfer: transfer });
  const date = page.getByLabel("When did you download this file?");
  await date.waitFor();
  await date.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Preview for @field_notes" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.startsWith("Preview for"));
  await noSidewaysScroll(page, "upload preview on a phone");
  await axe(page, "upload preview on a phone");
  await shot(page, "upload-preview-phone");
  const button = page.getByRole("button", { name: "Import 1 reading", exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Imported 1 reading and 1 new post.").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "status");
  // The technical format is still there, with a template.
  await page.getByText("Other CSV", { exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download the template" }).click()]);
  assert.equal(download.suggestedFilename(), "irl-readings-template.csv");
  await noSidewaysScroll(page, "other CSV on a phone");
  await context.close();
});
