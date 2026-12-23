import assert from "node:assert/strict";
import test from "node:test";
import { ContractError } from "@ca/contracts";
import { csvCell, exportCsv, parseImportCsv, reportChoices, type CsvFile } from "../src/index.js";
import { account, addMember, followers, freshDatabase, plus, post, snapshot, user, workspace } from "./analytics-fixture.js";

const base = new Date("2026-10-05T08:00:00.000Z");
const denied = (code: string) => (error: unknown) => error instanceof ContractError && error.code === code;

test("a text cell can never start a formula, and a count stays a number", () => {
  for (const text of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", "  =1", "\u00a0=1", "\ufeff=1", "\u2060=1", "\u061c=1", "\u200e+1", "\u202e@x", "ok\n=HYPERLINK(\"http://evil\")", "＝1+1", "＋1", "－1", "＠x", "\tplain"]) {
    assert.match(csvCell(text), /^"'/, JSON.stringify(text));
  }
  for (const text of ["plain", "a=b", "1.2K", "me@example.com", "https://x.com/a?b=c", "it's"]) assert.equal(csvCell(text), `"${text}"`);
  assert.equal(csvCell("say \"hi\", then\nleave"), "\"say \"\"hi\"\", then\nleave\"");
  assert.equal(csvCell("=cmd|' /C calc'!A0"), "\"'=cmd|' /C calc'!A0\"");
  assert.deepEqual([csvCell(null), csvCell({ count: null }), csvCell({ count: "0" }), csvCell({ count: "-20" })], ["", "", "0", "-20"]);
  assert.throws(() => csvCell({ count: "=1" }));
});

test("CSV files hold one scope's rows, leave missing values empty and refuse everyone else", async () => {
  const { pool } = await freshDatabase("irl_csv_export");
  try {
    const owner = await user(pool, "csv-owner"), member = await user(pool, "csv-member"), stranger = await user(pool, "csv-stranger");
    const scopeId = await workspace(pool, owner, "Csv");
    await addMember(pool, scopeId, member);
    const own = await account(pool, scopeId, "x", "=HYPERLINK(\"http://evil\")");
    const second = await account(pool, scopeId, "x", "second");
    const elsewhere = await workspace(pool, stranger, "Elsewhere");
    const foreign = await account(pool, elsewhere, "x", "foreign");
    const secret = await post(pool, foreign, base);
    await snapshot(pool, foreign, secret, plus(base, 1), { likes: "7777" });

    const target = await post(pool, own, base);
    await pool.query("UPDATE posts SET manual_dedup_key = $2, canonical_url = 'https://x.com/a/status/1' WHERE id = $1", [target, "@launch, \"part\"\n=2"]);
    const first = await snapshot(pool, own, target, plus(base, 1), { likes: "9007199254740993", replies: "0", impressions: { missing: "NOT_RETURNED" } }, { source: "MANUAL" });
    const wrong = await snapshot(pool, own, target, plus(base, 2), { likes: "5" }, { source: "MANUAL" });
    const fixed = await snapshot(pool, own, target, plus(base, 2), { likes: { approx: "1.2K" } }, { source: "MANUAL", supersedes: wrong, collectedAt: plus(base, 3) });
    const never = await post(pool, second, null);
    const removed = await post(pool, second, base, { deleted: true });

    const rowsOf = async (file: CsvFile, extra: { accountId?: string; actorUserId?: string } = {}) => {
      let text = "";
      for await (const part of exportCsv(pool, { actorUserId: owner, scopeId, file, ...extra })) text += part;
      assert.equal(text[0], "\ufeff");
      const [header, ...cells] = parseImportCsv(text.slice(1));
      return { text, rows: cells.map((row) => { assert.equal(row.length, header!.length); return Object.fromEntries(header!.map((name, index) => [name, row[index]!])); }) };
    };
    const posts = await rowsOf("posts");
    const byId = (id: string) => posts.rows.find((row) => row.post_id === id)!;
    assert.deepEqual(posts.rows.map((row) => row.post_id).sort(), [target, never].sort(), "a removed post is left out");
    const row = byId(target);
    assert.deepEqual([row.account, row.name, row.link], ["'=HYPERLINK(\"http://evil\")", "'@launch, \"part\"\n=2", "https://x.com/a/status/1"]);
    // The corrected reading is only approximate, so the exact one before it is used, with its own time.
    assert.deepEqual([row.likes, row.likes_read_at, row.replies, row.impressions, row.impressions_read_at], ["9007199254740993", plus(base, 1).toISOString(), "0", "", ""]);
    assert.deepEqual([byId(never).likes, byId(never).published_at], ["", ""]);

    const readings = await rowsOf("readings");
    const reading = (id: string) => readings.rows.find((item) => item.reading_id === id)!;
    assert.equal(readings.rows.length, 3);
    assert.deepEqual([reading(first).likes, reading(first).replies, reading(first).impressions, reading(first).source], ["9007199254740993", "0", "", "manual"]);
    assert.match(reading(first).notes!, /impressions not entered/);
    assert.deepEqual([reading(wrong).likes, reading(wrong).state, reading(wrong).replaced_by_reading_id, reading(fixed).replaces_reading_id, reading(fixed).likes], ["5", "corrected", fixed, wrong, ""]);
    assert.match(reading(fixed).notes!, /likes about 1\.2K/);
    for (const file of [posts, readings]) assert.doesNotMatch(file.text, new RegExp(`7777|${secret}|${removed}|foreign`));
    assert.deepEqual((await rowsOf("posts", { accountId: second.id })).rows.map((item) => item.post_id).sort(), [never]);
    assert.equal((await rowsOf("readings", { accountId: second.id })).rows.length, 0);
    assert.equal((await rowsOf("posts", { actorUserId: member })).rows.length, 2, "a member may read, as in the JSON export");

    const open = (input: Partial<Parameters<typeof exportCsv>[1]>) => exportCsv(pool, { actorUserId: owner, scopeId, file: "posts", ...input }).next();
    await assert.rejects(() => open({ actorUserId: stranger }), denied("FORBIDDEN_SCOPE"));
    await assert.rejects(() => open({ accountId: foreign.id }), denied("NOT_FOUND"));
    // Access that ends during a download stops it.
    const parts = exportCsv(pool, { actorUserId: member, scopeId, file: "readings" });
    await parts.next();
    await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE user_id = $1", [member]);
    await assert.rejects(() => parts.next(), denied("FORBIDDEN_SCOPE"));
  } finally { await pool.end(); }
});

test("report choices give the reason a request would be refused for, before it is made", async () => {
  const { pool } = await freshDatabase("irl_report_choices");
  try {
    const owner = await user(pool, "choice-owner"), stranger = await user(pool, "choice-stranger");
    const scopeId = await workspace(pool, owner, "Choices");
    const typed = await account(pool, scopeId, "x", "typed"), collected = await account(pool, scopeId, "x", "collected"), empty = await account(pool, scopeId, "x", "empty"), fans = await account(pool, scopeId, "x", "fans");
    const good = await post(pool, typed, base), rounded = await post(pool, typed, plus(base, 1)), unread = await post(pool, typed, null);
    await snapshot(pool, typed, good, plus(base, 2), { likes: "0" }, { source: "MANUAL" });
    await snapshot(pool, typed, rounded, plus(base, 2), { likes: { approx: "1.2K" } }, { source: "MANUAL" });
    const official = await post(pool, collected, base);
    await snapshot(pool, collected, official, plus(base, 2), { likes: "5" });
    await followers(pool, fans, base, "10", { source: "MANUAL" });
    assert.equal((await reportChoices(pool, { actorUserId: owner, scopeId })).accounts.find((item) => item.id === fans.id)!.reason, "NO_EXACT_COUNT", "one follower count shows no change");
    await followers(pool, fans, plus(base, 5), "12", { source: "MANUAL" });
    const choices = await reportChoices(pool, { actorUserId: owner, scopeId });
    assert.deepEqual(Object.fromEntries(choices.accounts.map((item) => [item.id, item.reason])), { [typed.id]: null, [collected.id]: "COLLECTED_DATA", [empty.id]: "NO_EXACT_COUNT", [fans.id]: null });
    // Posts of blocked accounts come last.
    assert.deepEqual(choices.posts.map((item) => [item.id, item.reason]), [[rounded, "NO_EXACT_COUNT"], [good, null], [unread, "NO_EXACT_COUNT"], [official, "COLLECTED_DATA"]]);
    assert.equal(choices.morePosts, 0);
    await assert.rejects(() => reportChoices(pool, { actorUserId: stranger, scopeId }), denied("FORBIDDEN_SCOPE"));
  } finally { await pool.end(); }
});
