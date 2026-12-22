import assert from "node:assert/strict";
import test from "node:test";
import { withTransaction } from "@ca/database";
import { audienceChange, listPostFacts, listPostObservations, loadPostAnalytics, loadReportEvidence, scopeOverview } from "../src/index.js";
import { account, followers, freshDatabase, plus, post, snapshot, user, workspace } from "./analytics-fixture.js";

const base = new Date("2026-10-05T08:00:00.000Z");
const manual = "MANUAL" as const;

test("every surface uses the same one of two readings taken at the same instant", async () => {
  const { pool } = await freshDatabase("irl_reading_order");
  try {
    const actorUserId = await user(pool, "order-owner");
    const scopeId = await workspace(pool, actorUserId, "Order");
    const own = await account(pool, scopeId);
    const postId = await post(pool, own, plus(base, -1));
    await snapshot(pool, own, postId, base, { impressions: "500", likes: "50", replies: "0", reposts: "0" }, { source: manual });
    const at = plus(base, 2);
    // Entered at 10:01 with the highest id, then again at 10:05 with the lowest one. The later entry is the reading.
    await snapshot(pool, own, postId, at, { impressions: "1000", likes: "90", replies: "0", reposts: "0" }, { source: manual, id: "ffffffff-ffff-4fff-8fff-ffffffffffff", collectedAt: plus(at, 0.1) });
    const chosen = await snapshot(pool, own, postId, at, { impressions: "2000", likes: "110", replies: "0", reposts: "0" }, { source: manual, id: "00000000-0000-4000-8000-000000000001", collectedAt: plus(at, 0.2) });
    await followers(pool, own, base, "100", { source: manual });
    for (const [value, id, late] of [["170", "ffffffff-ffff-4fff-8fff-fffffffffffe", 0.1], ["150", "00000000-0000-4000-8000-000000000002", 0.2]] as const) {
      const made = await followers(pool, own, at, value, { source: manual, collectedAt: plus(at, late) });
      await pool.query("UPDATE account_snapshots SET id = $2 WHERE id = $1", [made, id]);
    }
    const range = { actorUserId, scopeId, from: plus(base, -2), to: plus(base, 10), knowledgeCutoffAt: plus(base, 10) };
    const analysis = await loadPostAnalytics(pool, { actorUserId, scopeId, postId, asOf: range.to, knowledgeCutoffAt: range.to });
    assert.equal(analysis.value, "110");
    assert.equal(analysis.metrics.likes.value, "110");
    assert.equal(analysis.metrics.likes.snapshotId, chosen);
    assert.equal(analysis.metrics.likes.velocity.perHour, 30, "(110 - 50) / 2 h");
    assert.equal(analysis.engagement.percent, 5.5, "110 / 2000");
    assert.equal(analysis.engagementRate, 0.055);
    const chart = await listPostObservations(pool, { actorUserId, scopeId, postId, asOf: range.to, knowledgeCutoffAt: range.to });
    assert.equal(chart.items.at(-1)!.metrics.likes.value, "110");
    const overview = await scopeOverview(pool, range);
    assert.equal(overview.lifetime[0]!.metrics.find((item) => item.metric === "likes")!.total, "110");
    assert.equal(overview.lifetime[0]!.weightedEngagementRate.percent, 5.5);
    assert.equal((await listPostFacts(pool, range)).items[0]!.metrics.likes.value, "110");
    const { result } = await withTransaction(pool, (client) => loadReportEvidence(client, { scopeId, subject: { type: "post", postId }, now: range.to }));
    assert.ok(result.ok);
    const fact = (kind: string) => result.bundle.facts.find((item) => item.kind === kind && ["likes", "core_engagements_per_impression"].includes(item.metric))!;
    assert.deepEqual(fact("COUNT").values, { count: "110" });
    assert.equal(fact("SPEED").values.perHour, 30);
    assert.equal(fact("ENGAGEMENT_RATE").values.percent, 5.5);
    const audience = await audienceChange(pool, { ...range, accountId: own.id });
    assert.equal(audience.net, "50");
    assert.equal(audience.observations.items.at(-1)!.value, "150", "the follower chart ends at the value the change uses");
    // One reading a page: ties are neither skipped nor repeated.
    const seen: string[] = [];
    for (let cursor: string | null | undefined; cursor !== null;) {
      const page = await audienceChange(pool, { ...range, accountId: own.id, limit: 1, ...(cursor ? { cursor } : {}) });
      seen.push(...page.observations.items.map((item) => item.value!));
      cursor = page.observations.nextCursor;
    }
    assert.deepEqual(seen, ["100", "170", "150"]);
  } finally { await pool.end(); }
});
