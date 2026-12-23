import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { audienceChange, listAccountHealth, scopeOverview } from "../src/index.js";
import { account, followers, freshDatabase, post, snapshot, user, workspace } from "./analytics-fixture.js";

const rejects = (code: string) => (error: unknown) => error instanceof ContractError && error.code === code;
const at = (iso: string) => new Date(iso);

let pool: pg.Pool;
test.before(async () => {
  pool = (await freshDatabase("irl_overview")).pool;
});
test.after(async () => {
  await pool.end();
});

test("overview counts each post once, keeps missing distinct from zero, respects corrections and the knowledge cutoff", async () => {
  const owner = await user(pool, "overview-owner");
  const scopeId = await workspace(pool, owner, "Overview");
  const main = await account(pool, scopeId, "x", "main");
  const quiet = await account(pool, scopeId, "x", "quiet");
  const otherOwner = await user(pool, "overview-other");
  const otherScope = await workspace(pool, otherOwner, "Elsewhere");
  const foreign = await account(pool, otherScope, "x", "foreign");

  // P1, published before the window: a start observation (duplicated by a second run) and an end observation (also duplicated).
  const p1 = await post(pool, main, at("2026-11-01T00:00:00Z"));
  for (let run = 0; run < 2; run += 1) await snapshot(pool, main, p1, at("2026-11-07T12:00:00Z"), { impressions: "1000", likes: "100", replies: "10", reposts: "5" });
  await snapshot(pool, main, p1, at("2026-11-10T00:00:00Z"), { impressions: "2000", likes: "150", replies: "15", reposts: "8" });
  for (let run = 0; run < 2; run += 1) await snapshot(pool, main, p1, at("2026-11-14T06:00:00Z"), { impressions: "3000", likes: "200", replies: "20", reposts: "10" });
  // P2: partial coverage at its latest observation.
  const p2 = await post(pool, main, at("2026-11-09T12:00:00Z"));
  await snapshot(pool, main, p2, at("2026-11-09T13:00:00Z"), { impressions: "800", likes: "40", replies: "4", reposts: "2" });
  await snapshot(pool, main, p2, at("2026-11-12T00:00:00Z"), { impressions: { missing: "PERMISSION_DENIED" }, likes: "60", replies: { missing: "NOT_RETURNED" }, reposts: "3" });
  // P3: a self-reported value of 1 corrected to 30 at the same measured time.
  const p3 = await post(pool, main, at("2026-11-10T12:00:00Z"));
  const p3Original = await snapshot(pool, main, p3, at("2026-11-10T18:00:00Z"), { impressions: "300", likes: "1", replies: "0", reposts: "0" }, { source: "MANUAL" });
  await snapshot(pool, main, p3, at("2026-11-10T18:00:00Z"), { impressions: "300", likes: "30", replies: "0", reposts: "0" }, { source: "MANUAL", supersedes: p3Original, collectedAt: at("2026-11-11T00:00:00Z") });
  // P4: approximate likes and an exact zero impressions count.
  const p4 = await post(pool, main, at("2026-11-11T00:00:00Z"));
  await snapshot(pool, main, p4, at("2026-11-11T05:00:00Z"), { impressions: "0", likes: { approx: "1.2K" }, replies: "2", reposts: "1" });
  // P5: exact zero denominator.
  const p5 = await post(pool, main, at("2026-11-12T00:00:00Z"));
  await snapshot(pool, main, p5, at("2026-11-12T04:00:00Z"), { impressions: "0", likes: "5", replies: "0", reposts: "0" });
  // P6: its only observation was learned after the knowledge cutoff (a later backdated import).
  const p6 = await post(pool, main, at("2026-11-13T00:00:00Z"));
  await snapshot(pool, main, p6, at("2026-11-13T12:00:00Z"), { likes: "70" }, { source: "IMPORT", collectedAt: at("2026-11-20T00:00:00Z") });
  // P7: discovered after the cutoff; P8: deleted.
  await post(pool, main, at("2026-11-14T00:00:00Z"), { discoveredAt: at("2026-11-20T00:00:00Z") });
  const p8 = await post(pool, main, at("2026-11-14T00:00:00Z"), { deleted: true });
  await snapshot(pool, main, p8, at("2026-11-14T01:00:00Z"), { likes: "5000" });
  // P9: start is official, end is self-reported. P10: a counter decrease across the window.
  const p9 = await post(pool, main, at("2026-11-02T00:00:00Z"));
  await snapshot(pool, main, p9, at("2026-11-07T00:00:00Z"), { likes: "10" });
  await snapshot(pool, main, p9, at("2026-11-13T00:00:00Z"), { likes: "50" }, { source: "MANUAL" });
  const p10 = await post(pool, main, at("2026-11-03T00:00:00Z"));
  await snapshot(pool, main, p10, at("2026-11-06T12:00:00Z"), { likes: "500" });
  await snapshot(pool, main, p10, at("2026-11-13T06:00:00Z"), { likes: "480" });
  // P11: a count above the JavaScript safe-integer range. P12: a second rate post.
  const p11 = await post(pool, main, at("2026-11-14T00:00:00Z"));
  await snapshot(pool, main, p11, at("2026-11-14T02:00:00Z"), { impressions: { missing: "NOT_RETURNED" }, likes: "9007199254740993", replies: "0", reposts: "0" });
  const p12 = await post(pool, main, at("2026-11-14T03:00:00Z"));
  await snapshot(pool, main, p12, at("2026-11-14T09:00:00Z"), { impressions: "2000", likes: "90", replies: "5", reposts: "5" });
  // P13: a correction chain A <- A' <- A'' whose corrections were stored with earlier collection times,
  // so only the supersession rule (not the collection-time ordering) can choose A'' = 7.
  const p13 = await post(pool, main, at("2026-11-09T00:00:00Z"));
  const a0 = await snapshot(pool, main, p13, at("2026-11-09T10:00:00Z"), { likes: "5" }, { source: "MANUAL", collectedAt: at("2026-11-09T12:00:00Z") });
  const a1 = await snapshot(pool, main, p13, at("2026-11-09T10:00:00Z"), { likes: "6" }, { source: "MANUAL", supersedes: a0, collectedAt: at("2026-11-09T11:00:00Z") });
  await snapshot(pool, main, p13, at("2026-11-09T10:00:00Z"), { likes: "7" }, { source: "MANUAL", supersedes: a1, collectedAt: at("2026-11-09T10:30:00Z") });
  // P14: an imported start value of 10 corrected (manually) to 12, then 20 at the end: window change +8.
  const p14 = await post(pool, main, at("2026-11-01T00:00:00Z"));
  const p14Start = await snapshot(pool, main, p14, at("2026-11-07T00:00:00Z"), { likes: "10" }, { source: "IMPORT" });
  await snapshot(pool, main, p14, at("2026-11-07T00:00:00Z"), { likes: "12" }, { source: "MANUAL", supersedes: p14Start, collectedAt: at("2026-11-07T01:00:00Z") });
  await snapshot(pool, main, p14, at("2026-11-13T00:00:00Z"), { likes: "20" }, { source: "MANUAL" });
  // P15: its start observation was learned after the cutoff, so it has no start.
  const p15 = await post(pool, main, at("2026-11-01T00:00:00Z"));
  await snapshot(pool, main, p15, at("2026-11-07T00:00:00Z"), { likes: "100" }, { collectedAt: at("2026-11-20T00:00:00Z") });
  await snapshot(pool, main, p15, at("2026-11-12T00:00:00Z"), { likes: "150" });
  // Another scope's post published and observed in the window.
  const foreignPost = await post(pool, foreign, at("2026-11-10T00:00:00Z"));
  await snapshot(pool, foreign, foreignPost, at("2026-11-11T00:00:00Z"), { impressions: "9999", likes: "7777", replies: "0", reposts: "0" });

  const window = { from: at("2026-11-08T00:00:00Z"), to: at("2026-11-15T00:00:00Z"), knowledgeCutoffAt: at("2026-11-16T00:00:00Z") };
  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window });
  assert.equal(overview.lifetime.length, 1);
  const lifetime = overview.lifetime[0]!;
  assert.equal(lifetime.platform, "x");
  // P2, P3, P4, P5, P6, P11, P12, P13 are published in the window; P7 was not yet known and P8 is deleted.
  assert.equal(lifetime.posts, 8);
  const byMetric = Object.fromEntries(lifetime.metrics.map((metric) => [metric.metric, metric]));
  // likes: 60 + 30 (corrected) + 5 + 9007199254740993 + 90 + 7 (end of the correction chain).
  assert.deepEqual([byMetric.likes!.total, byMetric.likes!.postsWithValue, byMetric.likes!.missingReasons, byMetric.likes!.reason], ["9007199254741185", 6, { APPROXIMATE: 1, NO_OBSERVATION: 1 }, null]);
  // P2's newest reading has no replies or impressions, so its 13:00 values (4 and 800) are used. P13 was typed in without them.
  assert.deepEqual([byMetric.replies!.total, byMetric.replies!.postsWithValue, byMetric.replies!.missingReasons], ["11", 6, { NOT_ENTERED: 1, NO_OBSERVATION: 1 }]);
  assert.deepEqual([byMetric.reposts!.total, byMetric.reposts!.postsWithValue, byMetric.reposts!.missingReasons], ["9", 6, { NO_OBSERVATION: 1, NOT_ENTERED: 1 }]);
  // Exact zeros (P4, P5) are values; missing impressions are not.
  assert.deepEqual([byMetric.impressions!.total, byMetric.impressions!.postsWithValue, byMetric.impressions!.missingReasons], ["3100", 5, { NO_OBSERVATION: 1, NOT_RETURNED: 1, NOT_ENTERED: 1 }]);
  // Core engagements add P2's last complete reading: 40 + 4 + 2 = 46.
  assert.deepEqual([byMetric.core_engagements!.total, byMetric.core_engagements!.postsWithValue, byMetric.core_engagements!.missingReasons], ["9007199254741174", 5, { COMPONENT_REPLIES_NOT_ENTERED: 1, COMPONENT_LIKES_APPROXIMATE: 1, NO_OBSERVATION: 1 }]);
  assert.deepEqual(byMetric.likes!.bySegment, { "API_VERIFIED|official:observation-manual-stub-v1": 4, "SELF_REPORTED|self-reported:observation-manual-stub-v1": 2 });
  assert.deepEqual([byMetric.likes!.postsUsingOlderReading, byMetric.replies!.postsUsingOlderReading, byMetric.impressions!.postsUsingOlderReading, byMetric.core_engagements!.postsUsingOlderReading], [0, 1, 1, 1]);
  assert.equal(byMetric.impressions!.observedRange.min, "2026-11-09T13:00:00.000Z", "the older reading keeps its own time");
  assert.deepEqual(byMetric.likes!.observedRange, { min: "2026-11-09T10:00:00.000Z", max: "2026-11-14T09:00:00.000Z" });
  // Weighted rate = (46 + 30 + 100) / (800 + 300 + 2000) = 176 / 3100 = 0.0568; both sides of each post come from one reading.
  assert.deepEqual(lifetime.weightedEngagementRate, {
    status: "AVAILABLE", reason: null, denominator: "impressions", numerator: "176", denominatorValue: "3100", rate: 0.0568, percent: 5.6774, postsIncluded: 3, postsExcluded: 5, postsUsingOlderReading: 1,
    observedRange: { min: "2026-11-09T13:00:00.000Z", max: "2026-11-14T09:00:00.000Z" },
    excluded: { COMPONENT_REPLIES_NOT_ENTERED: 1, COMPONENT_LIKES_APPROXIMATE: 1, ZERO_DENOMINATOR: 1, NO_OBSERVATION: 1, DENOMINATOR_NOT_RETURNED: 1 },
  });

  const change = overview.windowChange[0]!;
  assert.equal(change.posts, 12);
  const changeBy = Object.fromEntries(change.metrics.map((metric) => [metric.metric, metric]));
  // likes: P1 +100 (duplicate runs counted once), P10 -20, P14 +8 from its corrected import start (import and its
  // manual correction share the self-reported segment); P9 crosses official -> self-reported; P15's start was learned
  // after the cutoff; posts published inside the window have no start.
  assert.equal(changeBy.likes!.netChange, "88");
  assert.equal(changeBy.likes!.postsWithChange, 3);
  assert.equal(changeBy.likes!.postsDecreased, 1);
  assert.deepEqual(changeBy.likes!.excluded, { INCOMPATIBLE_SOURCE: 1, PUBLISHED_IN_WINDOW_NO_START: 6, END_APPROXIMATE: 1, NO_START_OBSERVATION: 1 });
  assert.deepEqual(changeBy.likes!.startObservedRange, { min: "2026-11-06T12:00:00.000Z", max: "2026-11-07T12:00:00.000Z" });
  assert.deepEqual(changeBy.likes!.endObservedRange, { min: "2026-11-13T00:00:00.000Z", max: "2026-11-14T06:00:00.000Z" });
  assert.equal(changeBy.impressions!.netChange, "2000");
  // P2's newest reading lacks impressions, but its 13:00 one has them, so it is left out for its missing start instead.
  assert.deepEqual(changeBy.impressions!.excluded, { PUBLISHED_IN_WINDOW_NO_START: 5, END_NOT_RETURNED: 3, END_NOT_ENTERED: 3 });
  assert.equal(changeBy.core_engagements!.netChange, "115");
  assert.equal(overview.score, null);
  assert.equal(overview.projection, null);
  assert.equal(JSON.stringify(overview).includes("7777"), false);

  // A later knowledge cutoff discloses itself and includes the backdated P6 value.
  const later = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window, knowledgeCutoffAt: at("2026-11-21T00:00:00Z") });
  assert.equal(later.knowledgeCutoffAt, "2026-11-21T00:00:00.000Z");
  assert.equal(later.lifetime[0]!.posts, 9);
  assert.equal(later.lifetime[0]!.metrics.find((metric) => metric.metric === "likes")!.total, "9007199254741255");
  // With P15's start now known, its +50 joins the window change.
  assert.equal(later.windowChange[0]!.metrics.find((metric) => metric.metric === "likes")!.netChange, "138");
  // Before the correction was learned, P3 counts its original 1.
  const beforeCorrection = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window, knowledgeCutoffAt: at("2026-11-10T20:00:00Z") });
  const likesBefore = beforeCorrection.lifetime[0]!.metrics.find((metric) => metric.metric === "likes")!;
  assert.equal(likesBefore.total, "48"); // P2 40 (13:00 observation), P3 1, P13 7; later posts are unobserved at this cutoff.

  // One account with no posts: totals are unavailable, not zero.
  const quietOnly = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window, accountId: quiet.id });
  assert.equal(quietOnly.lifetime[0]!.posts, 0);
  assert.equal(quietOnly.lifetime[0]!.metrics.every((metric) => metric.total === null && metric.status === "UNAVAILABLE" && metric.reason === "NO_POSTS_IN_SELECTION"), true);
  assert.deepEqual([quietOnly.lifetime[0]!.weightedEngagementRate.rate, quietOnly.lifetime[0]!.weightedEngagementRate.reason], [null, "NO_POSTS_IN_SELECTION"]);
  assert.equal(quietOnly.windowChange[0]!.metrics.every((metric) => metric.reason === "NO_POSTS_OBSERVED_IN_WINDOW"), true);
  // An account created after the knowledge cutoff is not listed in a replay at that cutoff.
  const lateAccount = await account(pool, scopeId, "linkedin", "late");
  await pool.query("UPDATE scope_accounts SET created_at = '2026-11-25T00:00:00Z' WHERE id = $1", [lateAccount.id]);
  const replayed = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window });
  assert.deepEqual(replayed.lifetime.map((group) => group.platform), ["x"]);
  assert.equal(replayed.audience.some((item) => item.accountId === lateAccount.id), false);

  // Scope isolation, forged account and range limits.
  await assert.rejects(() => scopeOverview(pool, { actorUserId: owner, scopeId: otherScope, ...window }), rejects("FORBIDDEN_SCOPE"));
  await assert.rejects(() => scopeOverview(pool, { actorUserId: owner, scopeId, ...window, accountId: foreign.id }), rejects("NOT_FOUND"));
  await assert.rejects(() => scopeOverview(pool, { actorUserId: owner, scopeId, from: at("2025-01-01T00:00:00Z"), to: at("2026-11-15T00:00:00Z"), knowledgeCutoffAt: window.knowledgeCutoffAt }), rejects("VALIDATION_ERROR"));
  await assert.rejects(() => scopeOverview(pool, { actorUserId: owner, scopeId, from: window.to, to: window.from, knowledgeCutoffAt: window.knowledgeCutoffAt }), rejects("VALIDATION_ERROR"));
  const foreignView = await scopeOverview(pool, { actorUserId: otherOwner, scopeId: otherScope, ...window });
  assert.equal(foreignView.lifetime[0]!.metrics.find((metric) => metric.metric === "likes")!.total, "7777");
});

test("follower change uses irregular exact observations once, never a zero, and never attributes follows to posts", async () => {
  const owner = await user(pool, "audience-owner");
  const scopeId = await workspace(pool, owner, "Audience");
  const main = await account(pool, scopeId, "x", "main");
  const single = await account(pool, scopeId, "x", "single");
  const zero = await account(pool, scopeId, "x", "zero");
  const empty = await account(pool, scopeId, "x", "empty");
  const otherScope = await workspace(pool, owner, "Other audience");
  const foreign = await account(pool, otherScope, "x", "foreign");
  await followers(pool, main, at("2026-11-07T23:00:00Z"), "900");
  await followers(pool, main, at("2026-11-08T01:30:00Z"), "1000");
  await followers(pool, main, at("2026-11-08T01:30:00Z"), "1000"); // duplicate run, same instant
  await followers(pool, main, at("2026-11-09T13:00:00Z"), { missing: "NOT_RETURNED" });
  await followers(pool, main, at("2026-11-11T07:45:00Z"), { approx: "1.1K" });
  await followers(pool, main, at("2026-11-08T00:30:00Z"), "950", { source: "MANUAL" }); // first in the window, but self-reported
  await followers(pool, main, at("2026-11-14T22:00:00Z"), "5000", { collectedAt: at("2026-11-20T00:00:00Z") }); // last in the window, learned after the cutoff
  const last = await followers(pool, main, at("2026-11-14T19:15:00Z"), "1100");
  await followers(pool, main, at("2026-11-15T03:00:00Z"), "1200"); // after the window
  await followers(pool, single, at("2026-11-10T00:00:00Z"), "50");
  await followers(pool, zero, at("2026-11-09T00:00:00Z"), "0");
  await followers(pool, zero, at("2026-11-10T00:00:00Z"), "5");
  await followers(pool, foreign, at("2026-11-10T00:00:00Z"), "1");
  await followers(pool, foreign, at("2026-11-11T00:00:00Z"), "2");

  const window = { from: at("2026-11-08T00:00:00Z"), to: at("2026-11-15T00:00:00Z"), knowledgeCutoffAt: at("2026-11-16T00:00:00Z") };
  const page1 = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, limit: 1 });
  assert.equal(page1.status, "AVAILABLE");
  // Two runs stored 1000 at 01:30; the start is that instant (either duplicate), not the pre-window 900 and not the self-reported 950.
  assert.deepEqual([page1.start?.observedAt, page1.start?.value], ["2026-11-08T01:30:00.000Z", "1000"]);
  assert.equal(page1.end?.snapshotId, last);
  // 1000 -> 1100 over 6 days 17 h 45 min = 161.75 h: 100 / 161.75 = 0.6182/h, 10%.
  assert.deepEqual([page1.net, page1.elapsedHours, page1.velocityPerHour, page1.growthPercent], ["100", 161.75, 0.6182, 10]);
  assert.equal(page1.conversion, null);
  assert.equal(page1.conversionReason, "ACCOUNT_LEVEL_DELTA_DOES_NOT_ATTRIBUTE_FOLLOWS_TO_POSTS");
  assert.deepEqual(page1.coverage, { observations: 6, exactInstants: 3 });
  // Keyset pages of one item walk every stored observation once, including both same-instant duplicates.
  const seen: Array<[string, string | null, string | null, string | null]> = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, limit: 1, ...(cursor ? { cursor } : {}) });
    seen.push(...page.observations.items.map((item): [string, string | null, string | null, string | null] => [item.observedAt, item.value, item.availability, item.display]));
    cursor = page.observations.nextCursor;
    pages += 1;
  } while (cursor && pages < 10);
  assert.deepEqual(seen, [
    ["2026-11-08T00:30:00.000Z", "950", "PRESENT", null],
    ["2026-11-08T01:30:00.000Z", "1000", "PRESENT", null],
    ["2026-11-08T01:30:00.000Z", "1000", "PRESENT", null],
    ["2026-11-09T13:00:00.000Z", null, "NOT_RETURNED", null],
    ["2026-11-11T07:45:00.000Z", null, "PRESENT", "1.1K"],
    ["2026-11-14T19:15:00.000Z", "1100", "PRESENT", null],
  ]);
  // The 5000 observed at the window edge was learned on 2026-11-20: it is the end only under a later cutoff.
  const later = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, knowledgeCutoffAt: at("2026-11-21T00:00:00Z") });
  assert.equal(later.coverage.observations, 7);
  assert.deepEqual([later.end?.value, later.net], ["5000", "4000"]);

  const one = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: single.id, ...window });
  assert.deepEqual([one.status, one.reason, one.net, one.end?.value], ["UNAVAILABLE", "FEWER_THAN_TWO_COMPATIBLE_INSTANTS", null, "50"]);
  const fromZero = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: zero.id, ...window });
  assert.deepEqual([fromZero.net, fromZero.growthPercent, fromZero.growthPercentReason], ["5", null, "START_NOT_POSITIVE"]);
  const none = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: empty.id, ...window });
  assert.deepEqual([none.status, none.reason, none.net], ["UNAVAILABLE", "NO_OBSERVATION", null]);

  await assert.rejects(() => audienceChange(pool, { actorUserId: owner, scopeId, accountId: foreign.id, ...window }), rejects("NOT_FOUND"));
  await assert.rejects(() => audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, limit: 101 }), rejects("VALIDATION_ERROR"));
  await assert.rejects(() => audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, cursor: "not-a-cursor" }), rejects("VALIDATION_ERROR"));
  const forgedCursor = Buffer.from(JSON.stringify({ version: 1, id: "not-a-uuid", sort: "2026-11-09T00:00:00.000Z" })).toString("base64url");
  await assert.rejects(() => audienceChange(pool, { actorUserId: owner, scopeId, accountId: main.id, ...window, cursor: forgedCursor }), rejects("VALIDATION_ERROR"));

  // The overview carries the same follower change per account, and nothing summed across accounts.
  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, ...window });
  assert.deepEqual(overview.audience.map((item) => [item.displayHandle, item.status, item.net]).sort(), [["empty", "UNAVAILABLE", null], ["main", "AVAILABLE", "100"], ["single", "UNAVAILABLE", null], ["zero", "AVAILABLE", "5"]]);
});

test("account health separates automatic collection from manual entry, and overview selection is bounded", async () => {
  const owner = await user(pool, "health-owner");
  const scopeId = await workspace(pool, owner, "Health");
  const main = await account(pool, scopeId, "x", "main");
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'MANUAL', $4, 1, 'SUCCEEDED', '2026-11-12T00:00:00Z')", [randomUUID(), scopeId, main.id, `manual-${randomUUID()}`]);
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'IMPORT', $4, 1, 'SUCCEEDED', '2026-11-13T00:00:00Z')", [randomUUID(), scopeId, main.id, `import-${randomUUID()}`]);
  const run = (trigger: string, finished: string, state = "SUCCEEDED") => pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, $4, $5, 1, $6, $7)", [randomUUID(), scopeId, main.id, trigger, `${trigger}-${randomUUID()}`, state, finished]);
  let [health] = await listAccountHealth(pool, { actorUserId: owner, scopeId });
  assert.equal(health?.lastCollectedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(health?.lastManualEntryAt, "2026-11-13T00:00:00.000Z");
  await run("CORRECTION", "2026-11-14T00:00:00Z");
  await run("REVIEW_IMPORT", "2026-11-15T00:00:00Z");
  await run("REFRESH", "2026-11-14T12:00:00Z", "FAILED");
  [health] = await listAccountHealth(pool, { actorUserId: owner, scopeId });
  assert.deepEqual([health?.lastCollectedAt, health?.lastManualEntryAt], ["2026-01-01T00:00:00.000Z", "2026-11-15T00:00:00.000Z"]);
  await run("REFRESH", "2026-11-14T13:00:00Z");
  await run("DISCOVERY", "2026-11-14T14:00:00Z");
  [health] = await listAccountHealth(pool, { actorUserId: owner, scopeId });
  assert.deepEqual([health?.lastCollectedAt, health?.lastManualEntryAt], ["2026-11-14T14:00:00.000Z", "2026-11-15T00:00:00.000Z"]);

  await pool.query(
    `INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source)
     SELECT gen_random_uuid(), $1, $2, 'bulk-' || n, '2026-11-10T00:00:00Z'::timestamptz + n * interval '1 second', '2026-11-10T00:00:00Z', 'MANUAL' FROM generate_series(1, 5001) AS n`,
    [scopeId, main.id],
  );
  await assert.rejects(() => scopeOverview(pool, { actorUserId: owner, scopeId, from: at("2026-11-08T00:00:00Z"), to: at("2026-11-15T00:00:00Z"), knowledgeCutoffAt: at("2026-11-16T00:00:00Z") }), rejects("VALIDATION_ERROR"));
});
