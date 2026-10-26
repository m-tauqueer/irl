import assert from "node:assert/strict";
import test from "node:test";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { IMPORT_FORMAT, commitImportBatch, loadPostAnalytics, loadPostCohort, previewImportBatch, readAnalysisReport, saveAnalysisReport } from "../src/index.js";
import { HOUR, account, addMember, freshDatabase, plus, post, snapshot, user, workspace, type FixtureAccount } from "./analytics-fixture.js";

const rejects = (code: string) => (error: unknown) => error instanceof ContractError && error.code === code;
const DAY = 24 * HOUR;

let pool: pg.Pool;
let owner: string;
let scopeId: string;

test.before(async () => {
  pool = (await freshDatabase("irl_cohort")).pool;
  owner = await user(pool, "cohort-owner");
  scopeId = await workspace(pool, owner, "Cohorts");
});
test.after(async () => {
  await pool.end();
});

test("same-age cohort from PostgreSQL uses one account, kind and source, exact data and pinned asOf", async () => {
  const main = await account(pool, scopeId, "x", "main");
  const other = await account(pool, scopeId, "x", "other");
  const foreignScope = await workspace(pool, owner, "Foreign");
  const foreign = await account(pool, foreignScope, "x", "foreign");
  const C = new Date("2026-11-20T00:00:00.000Z");
  const current = await post(pool, main, C);
  await snapshot(pool, main, current, plus(C, 1), { likes: "10", replies: "1", reposts: "1", impressions: "100" });
  const currentSixHours = await snapshot(pool, main, current, plus(C, 6), { likes: "60", replies: "5", reposts: "5", impressions: "1000" });
  // A later observation (8 h) exists but is after the pinned asOf.
  await snapshot(pool, main, current, plus(C, 8), { likes: "80", replies: "6", reposts: "6", impressions: "1500" });

  const day = (offset: number) => new Date(C.getTime() - offset * DAY);
  // D0: published 10 minutes earlier; its only observation (6h20 after publication) is after asOf.
  const d0 = await post(pool, main, new Date(C.getTime() - 10 * 60 * 1000));
  await snapshot(pool, main, d0, new Date(C.getTime() + 6 * HOUR + 10 * 60 * 1000), { likes: "999" });
  // D1: only an older lifetime count at 20 hours.
  const d1 = await post(pool, main, day(1));
  await snapshot(pool, main, d1, plus(day(1), 20), { likes: "500" });
  // D2: a self-reported value at 6 hours is a different source from the official current value.
  const d2 = await post(pool, main, day(2));
  await snapshot(pool, main, d2, plus(day(2), 6), { likes: "1" }, { source: "MANUAL" });
  // D3: an approximate value at 6 hours is not exact evidence.
  const d3 = await post(pool, main, day(3));
  await snapshot(pool, main, d3, plus(day(3), 6), { likes: { approx: "1.2K" } });
  // D4..D13: ten eligible references (1 h: 10, 6 h: 30..120).
  const eligible: Array<{ id: string; one: string; six: string }> = [];
  for (let index = 0; index < 10; index += 1) {
    const published = day(4 + index);
    const id = await post(pool, main, published);
    const one = await snapshot(pool, main, id, plus(published, 1), { likes: "10" });
    const six = await snapshot(pool, main, id, plus(published, 6), { likes: String(30 + 10 * index) });
    eligible.push({ id, one, six });
  }
  // Not candidates: a reply-kind post, a deleted post, another account's post and another scope's post.
  const reply = await post(pool, main, day(1.5), { kind: "reply" });
  await snapshot(pool, main, reply, plus(day(1.5), 6), { likes: "7" });
  const deleted = await post(pool, main, day(2.5), { deleted: true });
  await snapshot(pool, main, deleted, plus(day(2.5), 6), { likes: "7" });
  for (const owned of [other, foreign] as FixtureAccount[]) {
    const id = await post(pool, owned, day(1));
    await snapshot(pool, owned, id, plus(day(1), 6), { likes: "7" });
  }

  const asOf = plus(C, 6);
  const cutoff = new Date(asOf.getTime() + 5000);
  const cohort = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: cutoff });
  assert.equal(cohort.count.status, "AVAILABLE");
  assert.deepEqual(cohort.count.current, { startSnapshotId: null, snapshotId: currentSixHours, value: "60", ageHours: 6, intervalHours: null });
  assert.equal(cohort.count.toleranceSeconds, 36 * 60);
  assert.equal(cohort.count.candidateCount, 14);
  assert.equal(cohort.count.examined, 14);
  assert.deepEqual(cohort.count.excluded, { NO_OBSERVATION_AT_AGE: 3, INCOMPATIBLE_SOURCE: 1, COUNTER_DECREASE: 0, INTERVAL_MISMATCH: 0 });
  assert.deepEqual(cohort.count.references.map((reference) => [reference.postId, reference.snapshotId, reference.value, reference.ageDifferenceSeconds]), eligible.map((item, index) => [item.id, item.six, String(30 + 10 * index), 0]));
  // Hand calculation: references 30..120 have median (70 + 80) / 2 = 75; 60 / 75 = 0.8; three are lower and one equal.
  assert.equal(cohort.count.baseline, "75");
  assert.equal(cohort.count.relativeMultiplier, 0.8);
  assert.equal(cohort.count.relativeChangePercent, -20);
  assert.equal(cohort.count.percentile, 35);
  assert.deepEqual(cohort.count.source, { trust: "API_VERIFIED", sourceVersion: "official:observation-manual-stub-v1" });
  // Velocity: current (60 - 10) / 5 h = 10/h. References (30..120 - 10) / 5 h = 4..22/h, median 13.
  assert.equal(cohort.velocity.status, "AVAILABLE");
  assert.equal(cohort.velocity.current?.value, 10);
  assert.equal(cohort.velocity.current?.intervalHours, 5);
  assert.deepEqual(cohort.velocity.references.map((reference) => reference.value), [4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
  assert.equal(cohort.velocity.baseline, 13);
  assert.equal(cohort.velocity.relativeMultiplier, 0.7692);
  assert.equal(cohort.velocity.percentile, 35);
  assert.equal(cohort.score, null);
  assert.equal(cohort.projection, null);
  assert.equal(cohort.evidenceSnapshotIds.includes(currentSixHours), true);

  // The post analytics response carries the same summary for every metric.
  const facts = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: current, asOf, knowledgeCutoffAt: cutoff });
  assert.equal(facts.metrics.likes.cohort.baseline, "75");
  assert.equal(facts.metrics.likes.value, "60");
  // No ingestion path classifies posts yet, so the kind is disclosed as unclassified.
  assert.equal(facts.post.postKind, "unclassified");
  // Cohort references are part of the evidence a saved report keeps.
  assert.equal(eligible.every((item) => facts.evidenceSnapshotIds.includes(item.six)), true);
  // Impressions exist only on the current post, so no reference qualifies.
  assert.equal(facts.metrics.impressions.cohort.status, "BASELINE_INSUFFICIENT");
  assert.equal(facts.metrics.impressions.cohort.cohortSize, 0);
  // Core engagement 60 + 5 + 5 = 70 over 1,000 impressions at the 6-hour observation.
  assert.equal(facts.metrics.core_engagements.value, "70");
  assert.equal(facts.engagement.rate, 0.07);
  assert.equal(facts.engagement.percent, 7);

  // At a later asOf the current age is 8 h; references observed only at 1 h and 6 h are outside the 48-minute tolerance.
  const later = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf: plus(C, 9), knowledgeCutoffAt: plus(C, 9) });
  assert.equal(later.count.current?.value, "80");
  assert.equal(later.count.status, "BASELINE_INSUFFICIENT");
  assert.equal(later.count.cohortSize, 0);
  assert.equal(later.count.baseline, null);

  // Scope and role checks: another scope's post is not found; a non-member is refused; a member can read.
  await assert.rejects(() => loadPostCohort(pool, { actorUserId: owner, scopeId: foreignScope, postId: current, metric: "likes", asOf, knowledgeCutoffAt: cutoff }), rejects("NOT_FOUND"));
  const stranger = await user(pool, "cohort-stranger");
  await assert.rejects(() => loadPostCohort(pool, { actorUserId: stranger, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: cutoff }), rejects("FORBIDDEN_SCOPE"));
  await addMember(pool, scopeId, stranger);
  assert.equal((await loadPostCohort(pool, { actorUserId: stranger, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: cutoff })).count.baseline, "75");
  // A post without a publication time has no age and so no cohort.
  const undated = await post(pool, main, null);
  await snapshot(pool, main, undated, plus(C, 2), { likes: "3" });
  const noAge = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: undated, metric: "likes", asOf, knowledgeCutoffAt: cutoff });
  assert.equal(noAge.count.status, "UNAVAILABLE");
  assert.equal(noAge.count.reason, "PUBLISHED_AT_MISSING");
});

test("later backdated imports stay out of an original report and its replay, and enter only a later cutoff", async () => {
  const manual = await account(pool, scopeId, "x", "imported");
  const P = new Date("2026-11-10T00:00:00.000Z");
  const current = await post(pool, manual, P);
  const references: string[] = [];
  for (let index = 0; index < 10; index += 1) references.push(await post(pool, manual, new Date(P.getTime() - (index + 1) * DAY)));
  const header = "post_id,observed_at,observation_key,likes,replies,reposts,impressions";
  const row = (postId: string, observed: Date, key: string, likes: number) => `${postId},${observed.toISOString()},${key},${likes},0,0,100`;
  const firstImportAt = new Date("2026-11-12T00:00:00.000Z");
  const firstRows = [row(current, plus(P, 6), "c6", 40), ...references.slice(0, 9).map((id, index) => row(id, new Date(P.getTime() - (index + 1) * DAY + 6 * HOUR), `r${index}`, 10 * (index + 1)))];
  const first = await previewImportBatch(pool, { actorUserId: owner, scopeId, accountId: manual.id, format: IMPORT_FORMAT, content: [header, ...firstRows].join("\n"), now: firstImportAt });
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: first.importId, expectedAdditions: 10, acceptExcluded: false, now: firstImportAt });

  const asOf = plus(P, 6);
  const originalCutoff = new Date("2026-11-12T00:00:01.000Z");
  const original = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: current, asOf, knowledgeCutoffAt: originalCutoff });
  assert.equal(original.metrics.likes.cohort.status, "BASELINE_INSUFFICIENT");
  assert.equal(original.metrics.likes.cohort.cohortSize, 9);
  assert.equal(original.metrics.likes.cohort.excluded.NO_OBSERVATION_AT_AGE, 1);
  assert.equal(original.metrics.likes.cohort.relativeMultiplier, null);
  const saved = await saveAnalysisReport(pool, { actorUserId: owner, scopeId, postId: current, asOf, knowledgeCutoffAt: originalCutoff });

  // A backdated import learned on 2026-11-20 fills the tenth reference's 6-hour value.
  const lateImportAt = new Date("2026-11-20T00:00:00.000Z");
  const lateObserved = new Date(P.getTime() - 10 * DAY + 6 * HOUR);
  const late = await previewImportBatch(pool, { actorUserId: owner, scopeId, accountId: manual.id, format: IMPORT_FORMAT, content: [header, row(references[9]!, lateObserved, "r9", 100)].join("\n"), now: lateImportAt });
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: late.importId, expectedAdditions: 1, acceptExcluded: false, now: lateImportAt });

  // The saved report replays its stored facts, knowledge boundary and evidence (a storage round trip;
  // the recomputation below is what shows the cutoff excludes the later import).
  const replay = await readAnalysisReport(pool, { actorUserId: owner, scopeId, reportId: saved.reportId }) as typeof original;
  assert.deepEqual(replay.metrics.likes.cohort, JSON.parse(JSON.stringify(original.metrics.likes.cohort)));
  assert.equal(replay.knowledgeCutoffAt, originalCutoff.toISOString());
  // Recomputing at the original boundaries gives the same cohort: the import was learned later.
  const recomputed = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: originalCutoff });
  assert.equal(recomputed.count.cohortSize, 9);
  assert.equal(recomputed.count.references.some((reference) => reference.postId === references[9]), false);
  // A retrospective analysis with a later knowledge cutoff discloses that cutoff and includes the import.
  const retrospective = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: new Date("2026-11-20T00:00:01.000Z") });
  assert.equal(retrospective.knowledgeCutoffAt, "2026-11-20T00:00:01.000Z");
  assert.equal(retrospective.count.status, "AVAILABLE");
  assert.equal(retrospective.count.cohortSize, 10);
  // References 10..100: median (50 + 60) / 2 = 55; 40 / 55 = 0.7273; three lower, one equal -> 35.
  assert.equal(retrospective.count.baseline, "55");
  assert.equal(retrospective.count.relativeMultiplier, 0.7273);
  assert.equal(retrospective.count.relativeChangePercent, -27.2727);
  assert.equal(retrospective.count.percentile, 35);
  assert.deepEqual(retrospective.count.source, { trust: "SELF_REPORTED", sourceVersion: "self-reported:observation-manual-stub-v1" });
  const stored = await pool.query<{ evidence_snapshot_ids: string[] }>("SELECT evidence_snapshot_ids FROM analysis_reports WHERE id = $1", [saved.reportId]);
  assert.deepEqual(stored.rows[0]!.evidence_snapshot_ids, original.evidenceSnapshotIds);
  assert.equal(original.metrics.likes.cohort.references.length, 9);

  // A manual correction of an imported reference value (written with the manual source version) stays in
  // the self-reported segment and replaces the imported value once it is known.
  const imported = (await pool.query<{ id: string; observed_at: Date }>("SELECT id, observed_at FROM post_snapshots WHERE post_id = $1 AND source_kind = 'IMPORT'", [references[0]])).rows[0]!;
  await snapshot(pool, manual, references[0]!, imported.observed_at, { likes: "15", replies: "0", reposts: "0", impressions: "100" }, { source: "MANUAL", supersedes: imported.id, collectedAt: new Date("2026-11-21T00:00:00.000Z") });
  const corrected = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: new Date("2026-11-22T00:00:00.000Z") });
  assert.equal(corrected.count.cohortSize, 10);
  assert.deepEqual(corrected.count.references.find((reference) => reference.postId === references[0])?.value, "15");
  assert.equal(corrected.count.excluded.INCOMPATIBLE_SOURCE, 0);
});

test("cohort statistics stay exact above the JavaScript safe-integer range and corrections replace originals", async () => {
  const big = await account(pool, scopeId, "x", "big");
  const P = new Date("2026-11-01T00:00:00.000Z");
  const current = await post(pool, big, P);
  const base = 9007199254740993n;
  await snapshot(pool, big, current, plus(P, 2), { likes: (base + 5n).toString() }, { source: "MANUAL" });
  for (let index = 0; index < 10; index += 1) {
    const published = new Date(P.getTime() - (index + 1) * DAY);
    const id = await post(pool, big, published);
    const original = await snapshot(pool, big, id, plus(published, 2), { likes: index === 0 ? "1" : (base + BigInt(index)).toString() }, { source: "MANUAL" });
    // The first reference's 1 was corrected to base + 0 on 2026-11-01 at 03:00; the correction is effective at this cutoff.
    if (index === 0) await snapshot(pool, big, id, plus(published, 2), { likes: base.toString() }, { source: "MANUAL", supersedes: original, collectedAt: new Date("2026-11-01T03:00:00.000Z") });
  }
  const asOf = plus(P, 2);
  const cohort = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: new Date("2026-11-02T00:00:00.000Z") });
  assert.equal(cohort.count.cohortSize, 10);
  assert.equal(cohort.count.references.every((reference) => typeof reference.value === "string"), true);
  // Median of base+0..base+9 is base+4.5; base+5 is above five and equal to one: (5 + 0.5) / 10 = 55.
  assert.equal(cohort.count.baseline, "9007199254740997.5");
  assert.equal(cohort.count.percentile, 55);
  assert.equal(cohort.count.current?.value, "9007199254740998");
  // Before the correction was learned, the original 1 is the effective value: median unchanged, rank unchanged.
  const before = await loadPostCohort(pool, { actorUserId: owner, scopeId, postId: current, metric: "likes", asOf, knowledgeCutoffAt: new Date("2026-11-01T02:30:00.000Z") });
  assert.equal(before.count.references.some((reference) => reference.value === "1"), true);
  assert.equal(before.count.references.some((reference) => reference.value === base.toString()), false);
});
