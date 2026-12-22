import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { modelInput, type EvidenceBundle, type ReportSubject } from "@ca/domain";
import { IMPORT_FORMAT, commitImportBatch, loadPostAnalytics, loadReportEvidence, parseReportSubject, previewImportBatch, scopeOverview, type ReportBoundary } from "../src/index.js";
import { account, followers, freshDatabase, plus, post, snapshot, user, workspace, type FixtureAccount } from "./analytics-fixture.js";

let pool: pg.Pool, owner: string, scopeId: string;
const base = new Date("2026-10-05T08:00:00.000Z");
const now = new Date("2026-10-20T00:00:00.000Z");
before(async () => {
  ({ pool } = await freshDatabase("irl_report_evidence"));
  owner = await user(pool, "evidence-owner");
  scopeId = await workspace(pool, owner, "Evidence");
});
after(() => pool.end());

const load = (subject: ReportSubject, extra: { scope?: string; boundary?: ReportBoundary; at?: Date } = {}) => withTransaction(pool, (client) => loadReportEvidence(client, { scopeId: extra.scope ?? scopeId, subject, now: extra.at ?? now, ...(extra.boundary ? { boundary: extra.boundary } : {}) }));
const verdict = async (subject: ReportSubject, extra: Parameters<typeof load>[1] = {}) => { const { result } = await load(subject, extra); return result.ok ? "OK" : result.reason; };
async function bundleOf(subject: ReportSubject): Promise<EvidenceBundle> { const { result } = await load(subject); assert.ok(result.ok); return result.bundle; }
const manual = { source: "MANUAL" } as const;

/** One hand-entered account with twelve earlier posts and a target post with three observations. */
async function manualHistory(handle: string): Promise<{ owner: FixtureAccount; target: string; snaps: string[] }> {
  const own = await account(pool, scopeId, "x", handle);
  for (let index = 0; index < 12; index += 1) {
    const published = plus(base, -30 * (index + 1));
    const earlier = await post(pool, own, published);
    await snapshot(pool, own, earlier, plus(published, 6), { likes: String(50 + index) }, manual);
  }
  const target = await post(pool, own, base);
  const snaps = [
    await snapshot(pool, own, target, plus(base, 1), { likes: "20", impressions: "400", replies: "2", reposts: "1" }, manual),
    await snapshot(pool, own, target, plus(base, 3), { likes: "80", impressions: "1500", replies: "4", reposts: "2" }, manual),
    await snapshot(pool, own, target, plus(base, 6), { likes: "110", impressions: { approx: "2.1K" }, replies: "6", reposts: "4" }, manual),
  ];
  return { owner: own, target, snaps };
}

test("a post bundle repeats the engine's numbers and cites the exact snapshots", async () => {
  const { target, snaps } = await manualHistory("sample_handle");
  const bundle = await bundleOf({ type: "post", postId: target });
  const analysis = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: target, asOf: new Date(bundle.asOf), knowledgeCutoffAt: new Date(bundle.knowledgeCutoffAt) });
  const fact = (kind: string, metric: string) => bundle.facts.find((item) => item.kind === kind && item.metric === metric)!;
  assert.deepEqual(fact("COUNT", "likes").values, { count: "110" });
  assert.deepEqual(fact("COUNT", "likes").snapshotIds, [snaps[2]]);
  assert.equal(fact("SPEED", "likes").values.perHour, 10);
  assert.deepEqual(fact("SPEED", "likes").snapshotIds, [snaps[1], snaps[2]].sort());
  assert.deepEqual(fact("SPEED_CHANGE", "likes").snapshotIds, [...snaps].sort(), "a change of speed rests on three observations");
  const cohort = analysis.metrics.likes.cohort;
  assert.equal(cohort.cohortSize, 12);
  assert.deepEqual(fact("COUNT_COMPARISON", "likes").values, { current: "110", ageHours: 6, comparedPosts: 12, median: cohort.baseline, multiple: cohort.relativeMultiplier, differencePercent: cohort.relativeChangePercent, percentile: cohort.percentile });
  assert.equal(fact("COUNT_COMPARISON", "likes").direction, "UP");
  assert.equal(fact("COUNT_COMPARISON", "likes").snapshotIds.length, 13);
  assert.equal(bundle.asOf, plus(base, 6).toISOString());
  // The newest impressions reading is approximate, so the rate uses the reading before it, (80 + 4 + 2) / 1500, and the
  // engine says an older reading is used.
  assert.equal(fact("ENGAGEMENT_RATE", "core_engagements_per_impression").values.percent, 5.7333);
  assert.deepEqual(fact("ENGAGEMENT_RATE", "core_engagements_per_impression").snapshotIds, [snaps[1]]);
  assert.deepEqual(["LATEST_READING_NOT_EXACT", "NO_CAUSE", "SELF_REPORTED"].filter((code) => !bundle.limitations.includes(code)), []);
  assert.deepEqual(bundle.sources, [{ sourceKind: "MANUAL", trust: "SELF_REPORTED" }]);
  const sent = JSON.stringify(modelInput(bundle));
  for (const identity of [scopeId, target, snaps[2]!, "sample_handle", "2.1K"]) assert.equal(sent.includes(identity), false, identity);
});

test("the same data gives the same evidence at any time; new data gives new evidence; a replay keeps the old", async () => {
  const { owner: own, target } = await manualHistory("replay");
  const subject = { type: "post", postId: target } as const;
  const first = await load(subject);
  const later = await load(subject, { at: plus(now, 500) });
  assert.ok(first.result.ok && later.result.ok);
  assert.equal(later.result.fingerprint, first.result.fingerprint);
  await snapshot(pool, own, target, plus(base, 5), { likes: "100" }, { ...manual, collectedAt: plus(base, 50) });
  const changed = await load(subject);
  assert.ok(changed.result.ok);
  assert.notEqual(changed.result.fingerprint, first.result.fingerprint, "a backdated entry learned later is new evidence");
  const replay = await load(subject, { boundary: first.boundary! });
  assert.ok(replay.result.ok);
  assert.equal(replay.result.fingerprint, first.result.fingerprint);
  await pool.query("UPDATE scope_accounts SET generation = generation + 1 WHERE id = $1", [own.id]);
  const regenerated = await load(subject, { boundary: first.boundary! });
  assert.ok(regenerated.result.ok);
  assert.notEqual(regenerated.result.fingerprint, first.result.fingerprint);
});

test("official data blocks a report wherever it enters the account", async () => {
  const cases: Array<[string, (own: FixtureAccount, target: string) => Promise<unknown>]> = [
    ["an official observation on the post", (own, target) => snapshot(pool, own, target, plus(base, 7), { likes: "120" })],
    ["one learned after the boundary", (own, target) => snapshot(pool, own, target, plus(base, 7), { likes: "120" }, { collectedAt: plus(base, 90) })],
    ["one on a comparison post", async (own) => snapshot(pool, own, await post(pool, own, plus(base, -5)), plus(base, 1), { likes: "9" })],
    ["one official follower count", (own) => followers(pool, own, plus(base, 2), "900")],
    ["official post details without any observation", async (own) => pool.query("UPDATE posts SET metadata_source = 'OFFICIAL_API' WHERE id = $1", [await post(pool, own, plus(base, -9))])],
    ["an official call that stored nothing, such as a not-found answer", (own) => pool.query("INSERT INTO request_attempts (id, run_id, scope_id, account_id, endpoint_family, attempt_identity, dispatched_at, outcome, resource_estimate, reconciliation_state) VALUES ($1, $2, $3, $4, 'posts', 'call', now(), 'SUCCEEDED', '{}', 'CONFIRMED')", [randomUUID(), own.run, own.scopeId, own.id])],
    ["an identity check, which can merge posts", (own) => pool.query("INSERT INTO account_identity_evidence (id, scope_id, account_id, collector_id, adapter_version, outcome) VALUES ($1, $2, $3, 'fixture', 'fixture-1', 'AUTHOR_MISMATCH')", [randomUUID(), own.scopeId, own.id])],
  ];
  for (const [index, [name, change]] of cases.entries()) {
    const { owner: own, target } = await manualHistory(`blocked${index}`);
    const subject = { type: "post", postId: target } as const;
    const boundary = (await load(subject)).boundary!;
    await change(own, target);
    assert.equal(await verdict(subject), "POLICY_BLOCKED", name);
    assert.equal(await verdict(subject, { boundary }), "POLICY_BLOCKED", `${name}, at the earlier boundary`);
    assert.equal(await verdict({ type: "account_period", accountId: own.id, from: "2026-10-01", to: "2026-10-31" }), "POLICY_BLOCKED", `${name}, period report`);
  }
});

test("imported rows are allowed and keep their label", async () => {
  const own = await account(pool, scopeId, "x", "imported");
  const target = await post(pool, own, base);
  const content = `post_id,observed_at,observation_key,likes,replies,reposts,impressions\n${target},${plus(base, 2).toISOString()},row-1,12,1,0,300`;
  const preview = await previewImportBatch(pool, { actorUserId: owner, scopeId, accountId: own.id, format: IMPORT_FORMAT, content, now });
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: preview.importId, expectedAdditions: 1, acceptExcluded: false, now });
  const { result } = await load({ type: "post", postId: target });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.bundle.sources, [{ sourceKind: "IMPORT", trust: "SELF_REPORTED" }, { sourceKind: "MANUAL", trust: "SELF_REPORTED" }]);
});

test("a period bundle repeats the overview's numbers for one account", async () => {
  const { owner: own } = await manualHistory("period");
  await followers(pool, own, plus(base, -40), "1000", manual);
  const last = await followers(pool, own, plus(base, 4), "1030", manual);
  const grown = await post(pool, own, plus(base, -500));
  const start = await snapshot(pool, own, grown, plus(base, -200), { likes: "70" }, manual);
  const end = await snapshot(pool, own, grown, plus(base, 2), { likes: "64" }, manual);
  const subject = { type: "account_period", accountId: own.id, from: "2026-10-01", to: "2026-10-05" } as const;
  const bundle = await bundleOf(subject);
  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, accountId: own.id, from: new Date("2026-10-01T00:00:00.000Z"), to: new Date(bundle.asOf), knowledgeCutoffAt: new Date(bundle.knowledgeCutoffAt) });
  const total = overview.lifetime[0]!.metrics.find((item) => item.metric === "likes")!;
  assert.deepEqual(bundle.facts.find((item) => item.kind === "PERIOD_TOTAL" && item.metric === "likes")!.values, { total: total.total, posts: total.postsWithValue, postsLeftOut: total.postsMissing });
  const change = bundle.facts.find((item) => item.kind === "FOLLOWER_CHANGE")!;
  assert.deepEqual([change.values.netChange, change.direction, change.snapshotIds.includes(last)], ["30", "UP", true]);
  const moved = bundle.facts.find((item) => item.kind === "PERIOD_CHANGE" && item.metric === "likes")!;
  assert.deepEqual([moved.values.netChange, moved.direction, moved.snapshotIds], ["-6", "DOWN", [start, end].sort()]);
  const replies = bundle.facts.find((item) => item.kind === "PERIOD_TOTAL" && item.metric === "replies")!;
  assert.deepEqual([replies.values.posts, replies.values.postsLeftOut, replies.snapshotIds.length], [1, 3, 1], "a post without the metric is counted as left out and not cited");
  assert.ok(["TOTALS_ARE_LIFETIME", "COUNT_WENT_DOWN"].every((code) => bundle.limitations.includes(code)));
  assert.equal(await verdict({ ...subject, from: "2026-10-10", to: "2026-10-12" }), "NO_EVIDENCE");
});

test("another scope, a deleted post and an account being deleted read as not found", async () => {
  const { owner: own, target } = await manualHistory("scoped");
  const elsewhere = await workspace(pool, owner, "Elsewhere");
  const missing = (error: unknown) => error instanceof ContractError && error.code === "NOT_FOUND";
  await assert.rejects(load({ type: "post", postId: target }, { scope: elsewhere }), missing);
  await assert.rejects(load({ type: "account_period", accountId: own.id, from: "2026-10-01", to: "2026-10-05" }, { scope: elsewhere }), missing);
  await assert.rejects(load({ type: "post", postId: randomUUID() }), missing);
  assert.equal(await verdict({ type: "post", postId: await post(pool, own, base) }), "NO_EVIDENCE");
  await pool.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1", [target]);
  await assert.rejects(load({ type: "post", postId: target }), missing);
  await pool.query("UPDATE scope_accounts SET connection_status = 'DELETING' WHERE id = $1", [own.id]);
  await assert.rejects(load({ type: "account_period", accountId: own.id, from: "2026-10-01", to: "2026-10-05" }), missing);
});

test("subjects are parsed strictly", () => {
  const id = randomUUID();
  assert.deepEqual(parseReportSubject({ accountId: id, from: "2026-01-01", to: "2026-12-31" }), { type: "account_period", accountId: id, from: "2026-01-01", to: "2026-12-31" });
  for (const value of [{}, { postId: id, accountId: id }, { accountId: id }, { accountId: id, from: "2026-02-30", to: "2026-03-01" }, { accountId: id, from: "2026-03-02", to: "2026-03-01" }, { accountId: id, from: "2025-01-01", to: "2026-12-31" }, { accountId: id, from: "1999-12-31", to: "2000-01-02" }]) assert.throws(() => parseReportSubject(value), ContractError);
});
