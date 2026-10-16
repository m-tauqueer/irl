import assert from "node:assert/strict";
import test from "node:test";
import { acceleration, compareWithCohort, coreEngagement, engagementRate, followerChange, netVelocity, portfolioSum, selectCohort, selectVelocityCohort, visiblePoints, type CohortCandidate, type CountPoint } from "../src/index.js";

function point(id: string, iso: string, value: number | null, collected = iso, extra: Partial<CountPoint> = {}): CountPoint {
  return { id, observedAt: new Date(iso), collectedAt: new Date(collected), value, exact: extra.exact ?? value !== null, trust: extra.trust ?? "API_VERIFIED", supersedesId: extra.supersedesId ?? null };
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

test("cohorts stay inside one account and percentiles use the documented rank", () => {
  const asOf = new Date("2026-10-07T12:00:00.000Z");
  const published = new Date("2026-10-07T00:00:00.000Z");
  const current: CohortCandidate = { id: "current", accountId: "account", platform: "x", kind: "original", metric: "x.impressions", trust: "API_VERIFIED", publishedAt: published, points: [] };
  const references = Array.from({ length: 10 }, (_, index) => ({
    id: `ref-${index}`,
    accountId: "account",
    platform: "x",
    kind: "original",
    metric: "x.impressions",
    trust: "API_VERIFIED" as const,
    publishedAt: new Date(published.getTime() - (index + 1) * 24 * 60 * 60 * 1000),
    points: [point(`p-${index}`, new Date(published.getTime() - (index + 1) * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000).toISOString(), index === 0 ? 200 : 100)],
  }));
  const cohort = selectCohort(current, [...references, { ...references[0]!, id: "other-account", accountId: "other" }], asOf, asOf);
  assert.equal(cohort.sample.length, 10);
  const comparison = compareWithCohort(200, [100, 100, 100, 100, 100, 100, 100, 100, 100, 200]);
  assert.equal(comparison.multiplier, 2);
  assert.equal(comparison.changePercent, 100);
  assert.equal(comparison.percentile, 95);
  assert.equal(compareWithCohort(100, Array(10).fill(100)).percentile, 50);
  assert.equal(compareWithCohort(5, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).status, "BASELINE_ZERO");
  assert.equal(compareWithCohort(5, [1, 2, 3]).status, "BASELINE_INSUFFICIENT");
  assert.equal(cohort.candidateCount, 10);
  const manual = selectCohort(current, [{ ...references[0]!, id: "manual", trust: "SELF_REPORTED" }], asOf, asOf);
  assert.equal(manual.sample.length, 0);
  const currentVelocity: CohortCandidate = {
    ...current,
    publishedAt: new Date("2026-10-07T00:00:00.000Z"),
    points: [point("c1", "2026-10-07T01:00:00.000Z", 0), point("c2", "2026-10-07T03:00:00.000Z", 20)],
  };
  const matched = references.slice(0, 10).map((post, index) => ({
    ...post,
    points: [
      point(`a-${index}`, new Date(post.publishedAt.getTime() + 60 * 60 * 1000).toISOString(), 0),
      point(`b-${index}`, new Date(post.publishedAt.getTime() + 3 * 60 * 60 * 1000).toISOString(), 10),
    ],
  }));
  const long = { ...matched[0]!, id: "long", points: [point("l1", new Date(matched[0]!.publishedAt.getTime() + 60 * 60 * 1000).toISOString(), 0), point("l2", new Date(matched[0]!.publishedAt.getTime() + 20 * 60 * 60 * 1000).toISOString(), 10)] };
  const velocities = selectVelocityCohort(currentVelocity, [...matched, long], new Date("2026-10-07T03:00:00.000Z"), new Date("2026-10-07T03:00:00.000Z"));
  assert.equal(velocities.sample.length, 10);
  assert.equal(velocities.excluded >= 1, true);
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
