import assert from "node:assert/strict";
import test from "node:test";
import { withTransaction } from "@ca/database";
import { loadReportEvidence, reportChoices } from "../src/index.js";
import { account, followers, freshDatabase, plus, post, snapshot, user, workspace, type FixtureAccount } from "./analytics-fixture.js";

const now = new Date("2026-12-01T12:00:00.000Z");
const ago = (days: number) => plus(now, -24 * days);
const manual = { source: "MANUAL" } as const;
const day = (at: Date) => at.toISOString().slice(0, 10);

test("what the AI Analyst offers is what a request gets, case by case", async () => {
  const { pool } = await freshDatabase("irl_report_agreement");
  try {
    const owner = await user(pool, "agree-owner");
    const scopeId = await workspace(pool, owner, "Agree");
    // Name, platform, expected answer for the account, and how it is filled. The expectation is checked twice below.
    const cases: Array<[string, string, string | null, (own: FixtureAccount) => Promise<unknown>]> = [
      ["one counted post", "x", null, async (own) => snapshot(pool, own, await post(pool, own, ago(5)), ago(4), { likes: "0" }, manual)],
      ["the only counted post was removed", "x", "NO_EXACT_COUNT", async (own) => snapshot(pool, own, await post(pool, own, ago(5), { deleted: true }), ago(4), { likes: "9" }, manual)],
      ["an undated post with one reading", "x", "NO_EXACT_COUNT", async (own) => snapshot(pool, own, await post(pool, own, null), ago(4), { likes: "9" }, manual)],
      ["an undated post with two readings", "x", null, async (own) => { const id = await post(pool, own, null); await snapshot(pool, own, id, ago(9), { likes: "9" }, manual); await snapshot(pool, own, id, ago(4), { likes: "12" }, manual); }],
      ["Instagram with reach only", "instagram", "NO_EXACT_COUNT", async (own) => { const id = await post(pool, own, ago(5)); const made = await snapshot(pool, own, id, ago(4), { likes: { missing: "NOT_RETURNED" } }, manual); await pool.query("UPDATE post_snapshots SET reach = 90, metric_metadata = '{\"reach\":{\"availability\":\"PRESENT\",\"quality\":\"EXACT\",\"value\":\"90\"}}' WHERE id = $1", [made]); }],
      ["a post from 700 days ago with one reading", "x", "NO_EXACT_COUNT", async (own) => snapshot(pool, own, await post(pool, own, ago(700)), ago(4), { likes: "9" }, manual)],
      ["the same post read twice", "x", null, async (own) => { const id = await post(pool, own, ago(700)); await snapshot(pool, own, id, ago(9), { likes: "9" }, manual); await snapshot(pool, own, id, ago(4), { likes: "12" }, manual); }],
      ["a rounded count only", "x", "NO_EXACT_COUNT", async (own) => snapshot(pool, own, await post(pool, own, ago(5)), ago(4), { likes: { approx: "1.2K" } }, manual)],
      ["one follower count", "x", "NO_EXACT_COUNT", (own) => followers(pool, own, ago(4), "10", manual)],
      ["two follower counts", "x", null, async (own) => { await followers(pool, own, ago(9), "10", manual); await followers(pool, own, ago(4), "12", manual); }],
      ["nothing", "x", "NO_EXACT_COUNT", async () => undefined],
      ["collected data", "x", "COLLECTED_DATA", async (own) => snapshot(pool, own, await post(pool, own, ago(5)), ago(4), { likes: "9" })],
    ];
    const owners: FixtureAccount[] = [];
    for (const [index, [, platform, , fill]] of cases.entries()) { const own = await account(pool, scopeId, platform, `case${index}`); await fill(own); owners.push(own); }
    const choices = await reportChoices(pool, { actorUserId: owner, scopeId, now });
    const answer = async (subject: Parameters<typeof loadReportEvidence>[1]["subject"]) => {
      const { result } = await withTransaction(pool, (client) => loadReportEvidence(client, { scopeId, subject, now }));
      return result.ok ? null : result.reason === "POLICY_BLOCKED" ? "COLLECTED_DATA" : "NO_EXACT_COUNT";
    };
    for (const [index, [name, , expected]] of cases.entries()) {
      const { id } = owners[index]!;
      assert.equal(choices.accounts.find((choice) => choice.id === id)!.reason, expected, `offered: ${name}`);
      // The server's answer for every start day of the last month and for a whole year: offered means one of them works.
      const answers = [];
      for (const days of [365, 60, ...Array.from({ length: 30 }, (_, back) => back)]) answers.push(await answer({ type: "account_period", accountId: id, from: day(ago(days)), to: day(now) }));
      assert.equal(answers.includes(null), expected === null, `requested: ${name}: ${[...new Set(answers)].join(", ")}`);
    }
    for (const choice of choices.posts) assert.equal(choice.reason, await answer({ type: "post", postId: choice.id }), `post ${choice.id}`);
    assert.ok(choices.posts.length >= 8);
  } finally { await pool.end(); }
});
