import assert from "node:assert/strict";
import test from "node:test";
import { acceleration, compareCountWithCohort, compareWithCohort, comparePeriods, coreEngagement, engagementRate, followerChange, netVelocity, portfolioSum, selectSameAgeCohort, selectSameAgeVelocityCohort, visiblePoints, type CohortPost, type CountPoint } from "../src/index.js";

function point(id: string, iso: string, value: number | null, collected = iso, extra: Partial<CountPoint> = {}): CountPoint {
  return { id, observedAt: new Date(iso), collectedAt: new Date(collected), value, exactValue: extra.exactValue ?? (value === null ? null : String(value)), sourceVersion: extra.sourceVersion ?? "official:v1", exact: extra.exact ?? value !== null, trust: extra.trust ?? "API_VERIFIED", supersedesId: extra.supersedesId ?? null };
}

test("engagement, velocity, and acceleration match the metric examples", () => {
  assert.deepEqual(coreEngagement([1, null, 3]), { status: "MISSING_COMPONENT", value: null });
  assert.equal(coreEngagement([1, 2, 3]).value, 6);
  assert.equal(engagementRate(0, 10, "impressions").value, 0);
  assert.equal(engagementRate(2, 0, "impressions").status, "UNAVAILABLE");
  assert.equal(engagementRate(2, null, "views").denominator, "views");
  const hour = netVelocity([point("a", "2026-10-07T10:30:00.000Z", 100), point("b", "2026-10-07T13:00:00.000Z", 250)]);
  assert.equal(hour.value, 60);
  assert.equal(hour.elapsedHours, 2.5);
  assert.equal(netVelocity([point("only", "2026-10-07T10:00:00.000Z", 1200)]).status, "UNAVAILABLE");
  assert.equal(netVelocity([point("exact", "2026-10-07T10:00:00.000Z", 10), point("approx", "2026-10-07T11:00:00.000Z", 99, "2026-10-07T11:00:00.000Z", { exact: false }), point("later", "2026-10-07T12:00:00.000Z", 20)]).value, 5);
  assert.equal(visiblePoints([point("future", "2026-10-08T00:00:00.000Z", 9)], new Date("2026-10-07T12:00:00.000Z"), new Date("2026-10-08T00:00:00.000Z")).length, 0);
  assert.equal(netVelocity([point("same-a", "2026-10-07T10:00:00.000Z", 1), point("same-b", "2026-10-07T10:00:00.000Z", 5)]).status, "UNAVAILABLE");
  assert.equal(netVelocity([point("drop-a", "2026-10-07T10:00:00.000Z", 10), point("drop-b", "2026-10-07T11:00:00.000Z", 4)]).status, "COUNTER_DECREASE");
  const ages = [
    point("h1", "2026-10-07T01:00:00.000Z", 1200),
    point("h3", "2026-10-07T03:00:00.000Z", 4000),
    point("h6", "2026-10-07T06:00:00.000Z", 7200),
  ];
  assert.equal(netVelocity(ages).value, 1066.6667);
  assert.equal(acceleration(ages).value, -133.3333);
  const corrected = visiblePoints([
    point("original", "2026-10-07T10:00:00.000Z", 100, "2026-10-07T10:00:00.000Z"),
    point("revision", "2026-10-07T10:00:00.000Z", 80, "2026-10-07T15:00:00.000Z", { supersedesId: "original" }),
  ], new Date("2026-10-07T12:00:00.000Z"), new Date("2026-10-07T12:00:00.000Z"));
  assert.deepEqual(corrected.map((item) => item.id), ["original"]);
});

const HOUR = 60 * 60 * 1000;
function at(base: Date, hours: number): string {
  return new Date(base.getTime() + hours * HOUR).toISOString();
}

test("cohorts use same-age exact references and percentiles use the documented rank", () => {
  const published = new Date("2026-10-07T00:00:00.000Z");
  const asOf = new Date("2026-10-07T12:00:00.000Z");
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c-12", at(published, 12), 200)] };
  const references: CohortPost[] = Array.from({ length: 10 }, (_, index) => {
    const refPublished = new Date(published.getTime() - (index + 1) * 24 * HOUR);
    return { id: `ref-${index}`, publishedAt: refPublished, points: [point(`p-${index}`, at(refPublished, 12), index === 0 ? 200 : 100)] };
  });
  const cohort = selectSameAgeCohort({ current, references, asOf, knowledgeCutoffAt: asOf });
  assert.equal(cohort.status, "AVAILABLE");
  assert.equal(cohort.references.length, 10);
  assert.equal(cohort.candidateCount, 10);
  assert.equal(cohort.current?.ageMs, 12 * HOUR);
  assert.equal(cohort.toleranceMs, 1.2 * HOUR);
  const comparison = compareCountWithCohort("200", cohort.references.map((reference) => String(reference.value)));
  assert.deepEqual(comparison, { status: "AVAILABLE", cohortSize: 10, baseline: "100", multiplier: 2, changePercent: 100, percentile: 95 });
  assert.equal(compareWithCohort(100, Array(10).fill(100)).percentile, 50);
  assert.equal(compareCountWithCohort("100", Array(10).fill("100")).percentile, 50);
  assert.equal(compareCountWithCohort("5", Array(10).fill("0")).status, "BASELINE_ZERO");
  assert.equal(compareCountWithCohort("5", ["1", "2", "3"]).status, "BASELINE_INSUFFICIENT");
  // Nine eligible references is below the minimum; ten is enough.
  const nine = selectSameAgeCohort({ current, references: references.slice(0, 9), asOf, knowledgeCutoffAt: asOf });
  assert.equal(nine.status, "BASELINE_INSUFFICIENT");
  assert.equal(nine.references.length, 9);
  // An even-sized sample takes the mean of the two central counts and keeps .5 exactly.
  assert.equal(compareCountWithCohort("6", ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]).baseline, "5.5");
  // Self-reported points are a different source segment from official points.
  const manual = selectSameAgeCohort({ current, references: [{ ...references[0]!, id: "manual", points: [point("m", at(references[0]!.publishedAt, 12), 5, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:v1" })] }], asOf, knowledgeCutoffAt: asOf });
  assert.equal(manual.references.length, 0);
  assert.equal(manual.excluded.INCOMPATIBLE_SOURCE, 1);
});

test("same-age cohort excludes out-of-tolerance lifetime counts, future data, later knowledge and decreases", () => {
  const published = new Date("2026-10-20T00:00:00.000Z");
  const asOf = new Date("2026-10-20T06:00:00.000Z");
  const cutoff = new Date("2026-10-20T06:00:05.000Z");
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c", at(published, 6), 60)] };
  const ref = (index: number, points: (base: Date) => CountPoint[]): CohortPost => {
    const base = new Date(published.getTime() - (index + 1) * 24 * HOUR);
    return { id: `r${index}`, publishedAt: base, points: points(base) };
  };
  const references = [
    // An old lifetime count at 30 days is not a 6-hour value.
    ref(0, (base) => [point("old", at(base, 720), 9000, at(base, 720))]),
    // Tolerance at 6 h is 36 min: 6h30 is inside, 6h40 is not.
    ref(1, (base) => [point("in", at(base, 6.5), 40)]),
    ref(2, (base) => [point("out", at(base, 6 + 40 / 60), 40)]),
    // Learned after the knowledge cutoff (backdated import).
    ref(3, (base) => [point("late", at(base, 6), 50, "2026-10-21T00:00:00.000Z")]),
    // A drop from 80 to 70 is a flagged decrease and is excluded.
    ref(4, (base) => [point("d1", at(base, 5), 80), point("d2", at(base, 6), 70)]),
    // Equal distance on both sides: the earlier observation wins.
    ref(5, (base) => [point("early", at(base, 5.5), 10), point("late-tie", at(base, 6.5), 20)]),
    // An approximate value is not exact evidence.
    ref(6, (base) => [point("approx", at(base, 6), null, undefined, { exact: false })]),
  ];
  // A reference published 10 minutes earlier: its 6-hour value would be at 05:50 + 6 h which is after asOf.
  const close: CohortPost = { id: "close", publishedAt: new Date(published.getTime() - 10 * 60 * 1000), points: [point("future", "2026-10-20T06:10:00.000Z", 1)] };
  const cohort = selectSameAgeCohort({ current, references: [close, ...references], asOf, knowledgeCutoffAt: cutoff });
  assert.equal(cohort.status, "BASELINE_INSUFFICIENT");
  assert.deepEqual(cohort.references.map((reference) => [reference.postId, reference.snapshotId, reference.value, reference.ageDifferenceMs]), [["r1", "in", "40", 30 * 60 * 1000], ["r5", "early", "10", -30 * 60 * 1000]]);
  assert.deepEqual(cohort.excluded, { NO_OBSERVATION_AT_AGE: 5, INCOMPATIBLE_SOURCE: 0, COUNTER_DECREASE: 1, INTERVAL_MISMATCH: 0 });
  assert.equal(cohort.candidateCount, 8);
  // The later-learned value becomes eligible only under a later knowledge cutoff.
  const later = selectSameAgeCohort({ current, references, asOf, knowledgeCutoffAt: new Date("2026-10-22T00:00:00.000Z") });
  assert.equal(later.references.some((reference) => reference.snapshotId === "late"), true);
  // No exact current value means no cohort, not a zero.
  assert.equal(selectSameAgeCohort({ current: { ...current, points: [] }, references, asOf, knowledgeCutoffAt: cutoff }).reason, "NO_EXACT_CURRENT_OBSERVATION");
});

test("velocity cohorts match both endpoint ages and the 20 percent duration rule", () => {
  const published = new Date("2026-10-07T00:00:00.000Z");
  const asOf = new Date("2026-10-07T03:00:00.000Z");
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c1", at(published, 1), 0), point("c2", at(published, 3), 20)] };
  const matched: CohortPost[] = Array.from({ length: 10 }, (_, index) => {
    const base = new Date(published.getTime() - (index + 1) * 24 * HOUR);
    return { id: `m${index}`, publishedAt: base, points: [point(`a${index}`, at(base, 1), 0), point(`b${index}`, at(base, 3), 10)] };
  });
  const longBase = new Date(published.getTime() - 20 * 24 * HOUR);
  const long: CohortPost = { id: "long", publishedAt: longBase, points: [point("l1", at(longBase, 1), 0), point("l2", at(longBase, 20), 10)] };
  const velocities = selectSameAgeVelocityCohort({ current, references: [...matched, long], asOf, knowledgeCutoffAt: asOf });
  assert.equal(velocities.status, "AVAILABLE");
  assert.equal(velocities.references.length, 10);
  assert.equal(velocities.current?.value, 10);
  assert.equal(velocities.references[0]?.value, 5);
  const comparison = compareWithCohort(10, velocities.references.map((reference) => Number(reference.value)));
  assert.equal(comparison.multiplier, 2);
  // `long` has no observation near the 3-hour end age, so it has no matched interval at all.
  assert.deepEqual(velocities.excluded, { NO_OBSERVATION_AT_AGE: 1, INCOMPATIBLE_SOURCE: 0, COUNTER_DECREASE: 0, INTERVAL_MISMATCH: 0 });
  assert.equal(velocities.toleranceMs, 18 * 60 * 1000);
  assert.equal(velocities.startToleranceMs, 6 * 60 * 1000);
  const decreaseBase = new Date(published.getTime() - 30 * 24 * HOUR);
  const decrease: CohortPost = { id: "dec", publishedAt: decreaseBase, points: [point("x1", at(decreaseBase, 1), 10), point("x2", at(decreaseBase, 2), 5), point("x3", at(decreaseBase, 3), 30)] };
  assert.equal(selectSameAgeVelocityCohort({ current, references: [decrease], asOf, knowledgeCutoffAt: asOf }).excluded.COUNTER_DECREASE, 1);
  // For a 1h -> 2h current interval, 1.09h -> 1.81h stays inside both age tolerances (6 and 12 minutes) but is 28% shorter.
  const hourInterval: CohortPost = { ...current, points: [point("h1", at(published, 1), 0), point("h2", at(published, 2), 20)] };
  const shortBase = new Date(published.getTime() - 31 * 24 * HOUR);
  const short: CohortPost = { id: "short", publishedAt: shortBase, points: [point("s1", at(shortBase, 1.09), 0), point("s2", at(shortBase, 1.81), 5)] };
  const shortResult = selectSameAgeVelocityCohort({ current: hourInterval, references: [short], asOf, knowledgeCutoffAt: asOf });
  assert.equal(shortResult.excluded.INTERVAL_MISMATCH, 1);
  assert.equal(shortResult.references.length, 0);
});

test("cohorts examine at most 100 earlier posts and keep at most 30 references", () => {
  const published = new Date("2026-10-07T00:00:00.000Z");
  const asOf = at(published, 6);
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c", asOf, 50)] };
  const make = (count: number, eligible: (index: number) => boolean): CohortPost[] => Array.from({ length: count }, (_, index) => {
    const base = new Date(published.getTime() - (index + 1) * HOUR * 24);
    return { id: `r${String(index).padStart(3, "0")}`, publishedAt: base, points: eligible(index) ? [point(`p${index}`, at(base, 6), index)] : [] };
  });
  const many = selectSameAgeCohort({ current, references: make(120, () => true), asOf: new Date(asOf), knowledgeCutoffAt: new Date(asOf) });
  assert.deepEqual([many.candidateCount, many.examined, many.references.length], [100, 30, 30]);
  assert.equal(many.references.at(-1)?.postId, "r029");
  // 80 ineligible, then 30 eligible: only 20 of them fall inside the 100-post lookback.
  const sparse = selectSameAgeCohort({ current, references: make(110, (index) => index >= 80), asOf: new Date(asOf), knowledgeCutoffAt: new Date(asOf) });
  assert.deepEqual([sparse.candidateCount, sparse.examined, sparse.references.length, sparse.excluded.NO_OBSERVATION_AT_AGE], [100, 100, 20, 80]);
});

test("cohort points never use negative ages, later observations, or values below an earlier count; self-reported sources share a segment", () => {
  const published = new Date("2026-10-07T00:00:00.000Z");
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c", at(published, 6), 50, undefined, { trust: "SELF_REPORTED", sourceVersion: "irl-import-csv-v1:observation-manual-stub-v1" })] };
  const base = new Date(published.getTime() - 24 * HOUR);
  // 100 at 4 h, 10 at 5 h, 50 at 6 h: the chosen 50 is below the earlier 100.
  const dip: CohortPost = { id: "dip", publishedAt: base, points: [point("a", at(base, 4), 100, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:observation-manual-stub-v1" }), point("b", at(base, 5), 10, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:observation-manual-stub-v1" }), point("d", at(base, 6), 50, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:observation-manual-stub-v1" })] };
  // A manual correction of an imported value is in the same self-reported segment as an imported current value.
  const corrected: CohortPost = { id: "corrected", publishedAt: new Date(base.getTime() - 24 * HOUR), points: [point("orig", at(new Date(base.getTime() - 24 * HOUR), 6), 1, undefined, { trust: "SELF_REPORTED", sourceVersion: "irl-import-csv-v1:observation-manual-stub-v1" }), point("fix", at(new Date(base.getTime() - 24 * HOUR), 6), 40, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:observation-manual-stub-v1", supersedesId: "orig" })] };
  const result = selectSameAgeCohort({ current, references: [dip, corrected], asOf: new Date(at(published, 6)), knowledgeCutoffAt: new Date(at(published, 6)) });
  assert.deepEqual(result.excluded, { NO_OBSERVATION_AT_AGE: 0, INCOMPATIBLE_SOURCE: 0, COUNTER_DECREASE: 1, INTERVAL_MISMATCH: 0 });
  assert.deepEqual(result.references.map((reference) => [reference.postId, reference.snapshotId, reference.value]), [["corrected", "fix", "40"]]);
  // A current age of 1 minute has a 5-minute tolerance; a point 3 minutes before the reference's publication is not used.
  const young: CohortPost = { id: "young", publishedAt: published, points: [point("y", new Date(published.getTime() + 60 * 1000).toISOString(), 3)] };
  const early: CohortPost = { id: "early", publishedAt: base, points: [point("e", new Date(base.getTime() - 3 * 60 * 1000).toISOString(), 0)] };
  assert.equal(selectSameAgeCohort({ current: young, references: [early], asOf: new Date(published.getTime() + 60 * 1000), knowledgeCutoffAt: new Date(published.getTime() + 60 * 1000) }).excluded.NO_OBSERVATION_AT_AGE, 1);
  // A request asOf after the current observation does not let references use data observed after that observation.
  const lateRef: CohortPost = { id: "late", publishedAt: new Date(published.getTime() - 10 * 60 * 1000), points: [point("l", new Date(published.getTime() + 6 * HOUR + 10 * 60 * 1000).toISOString(), 9, undefined, { trust: "SELF_REPORTED", sourceVersion: "manual:observation-manual-stub-v1" })] };
  const pinned = selectSameAgeCohort({ current, references: [lateRef], asOf: new Date(at(published, 9)), knowledgeCutoffAt: new Date(at(published, 9)) });
  assert.equal(pinned.excluded.NO_OBSERVATION_AT_AGE, 1);
});

test("cohort comparison keeps counts above the safe-integer range exact", () => {
  const big = (offset: bigint) => (9007199254740993n + offset).toString();
  const sample = Array.from({ length: 10 }, (_, index) => big(BigInt(index)));
  const result = compareCountWithCohort(big(5n), sample);
  // Median of +0..+9 is +4.5; the current value +5 is above it by exactly one half.
  assert.equal(result.baseline, "9007199254740997.5");
  assert.equal(result.percentile, 55);
  assert.equal(result.multiplier, 1);
  assert.equal(compareCountWithCohort(big(0n), sample).percentile, 5);
});

test("followers and portfolio totals do not invent zeros or causes", () => {
  assert.equal(followerChange(null, 10, 2).status, "UNAVAILABLE");
  assert.equal(followerChange(100, 80, 2).percent, -20);
  const totals = portfolioSum([
    { id: "a", latest: 10, numerator: 2, denominator: 10 },
    { id: "a", latest: 99, numerator: 9, denominator: 10 },
    { id: "b", latest: 5, numerator: null, denominator: null },
  ]);
  assert.equal(totals.posts, 2);
  assert.equal(totals.lifetimeSum, 104);
  assert.equal(totals.excluded, 1);
  assert.equal(totals.weightedRate, 0.9);
});

test("large exact counter subtraction preserves a one-count increase and source boundaries", () => {
  const start = { id: "large-a", observedAt: new Date("2026-10-07T10:00:00Z"), collectedAt: new Date("2026-10-07T10:00:00Z"), value: Number("9007199254740992"), exactValue: "9007199254740992", exact: true, trust: "SELF_REPORTED" as const };
  const end = { ...start, id: "large-b", observedAt: new Date("2026-10-07T11:00:00Z"), value: Number("9007199254740993"), exactValue: "9007199254740993" };
  assert.equal(netVelocity([start, end]).value, 1);
  assert.equal(netVelocity([start, { ...end, trust: "API_VERIFIED" }]).status, "UNAVAILABLE");
});

test("periods are compared only when both figures are above 0 and covered", () => {
  const side = (value: string | null, coverage = 1) => ({ value, coverage });
  assert.deepEqual(comparePeriods(side("60"), side("40")), { status: "AVAILABLE", changePercent: 50 });
  assert.deepEqual(comparePeriods(side("-50"), side("100")), { status: "CURRENT_NOT_ABOVE_ZERO", changePercent: null });
  assert.equal(comparePeriods(side("0"), side("100")).status, "CURRENT_NOT_ABOVE_ZERO");
  for (const before of ["-100", "0"]) for (const now of ["50", "-50", "0"]) assert.equal(comparePeriods(side(now), side(before)).status, "PREVIOUS_NOT_ABOVE_ZERO");
  assert.equal(comparePeriods(side("5", 0.79), side("4")).status, "CURRENT_COVERAGE_TOO_LOW");
  assert.equal(comparePeriods(side("5", 0.8), side("4", 0.79)).status, "PREVIOUS_COVERAGE_TOO_LOW");
});

test("two readings at one instant have one order: observed, then collected, then id; the last one is used", () => {
  const asOf = new Date("2026-10-07T12:00:00.000Z"), cutoff = new Date("2026-10-08T00:00:00.000Z");
  // The later-learned reading has the lower id, so ordering by id alone would pick 90.
  const ordered = visiblePoints([
    point("f", "2026-10-07T12:00:00.000Z", 90, "2026-10-07T12:01:00.000Z"),
    point("a", "2026-10-07T12:00:00.000Z", 110, "2026-10-07T12:05:00.000Z"),
    point("e", "2026-10-07T10:00:00.000Z", 50, "2026-10-07T10:01:00.000Z"),
    point("b", "2026-10-07T10:00:00.000Z", 70, "2026-10-07T10:05:00.000Z"),
  ], asOf, cutoff);
  assert.deepEqual(ordered.map((item) => item.id), ["e", "b", "f", "a"]);
  assert.equal(netVelocity(ordered).value, 20, "(110 - 70) / 2 h");
  // Same instant and same learning time: the higher id, in the comparison pool too.
  const published = new Date("2026-10-07T00:00:00.000Z");
  const current: CohortPost = { id: "current", publishedAt: published, points: [point("c1", at(published, 6), 10), point("c2", at(published, 6), 20)] };
  const references: CohortPost[] = Array.from({ length: 10 }, (_, index) => { const from = new Date(published.getTime() - (index + 1) * 24 * HOUR); return { id: `r${index}`, publishedAt: from, points: [point(`r${index}-a`, at(from, 6), 1), point(`r${index}-b`, at(from, 6), 5)] }; });
  const cohort = selectSameAgeCohort({ current, references, asOf, knowledgeCutoffAt: cutoff });
  assert.equal(cohort.current?.value, "20");
  assert.deepEqual([...new Set(cohort.references.map((item) => item.value))], ["5"]);
});
