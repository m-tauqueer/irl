import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { allowance, factText, failureOf, limitationText, offText, type Fact } from "../lib/reports.ts";

const fact = (kind: string, metric: string, values: Fact["values"], extra: Partial<Fact> = {}): Fact => ({ evidenceId: "E1", kind, metric, status: "AVAILABLE", values, direction: null, observedAt: null, snapshotIds: [], ...extra });

test("every kind of fact reads as a number with its basis, or as unavailable with a reason", () => {
  const cases: Array<[Fact, string, string, string | null]> = [
    [fact("COUNT", "likes", { count: "9007199254740993" }), "Likes", "9,007,199,254,740,993", null],
    [fact("SPEED", "likes", { perHour: 24.5, intervalHours: 4 }), "Likes per hour", "24.5", "over 4 h"],
    [fact("SPEED", "likes", { perHour: -2, intervalHours: 4 }, { status: "COUNTER_DECREASE" }), "Likes per hour", "−2", "over 4 h; the count went down"],
    [fact("SPEED_CHANGE", "likes", { perHourSquared: -3.1, spanHours: 8 }), "Change in likes per hour", "−3.1 /h²", "between two intervals over 8 h"],
    [fact("COUNT_COMPARISON", "likes", { current: "1490", median: "700", multiple: 2.1286, comparedPosts: 12, ageHours: 6, differencePercent: 112.86, percentile: 95 }), "Likes against earlier posts at the same age", "2.13×", "1,490 against a median of 700 in 12 posts at 6 h old; +113%; ranks above 95% of them, ties counting half"],
    [fact("COUNT_COMPARISON", "likes", { current: "14", comparedPosts: 3, requiredPosts: 10 }, { status: "BASELINE_INSUFFICIENT" }), "Likes against earlier posts at the same age", "Too few posts", "3 can be compared; 10 are needed"],
    [fact("COUNT_COMPARISON", "likes", { current: "14", comparedPosts: 12 }, { status: "BASELINE_ZERO" }), "Likes against earlier posts at the same age", "Not available", "the typical value is 0"],
    [fact("ENGAGEMENT_RATE", "core_engagements_per_impression", { engagements: "297", impressions: "9100", percent: 3.2637 }), "Engagement rate", "3.3%", "297 core engagements ÷ 9,100 impressions"],
    [fact("ENGAGEMENT_RATE", "core_engagements_per_impression", {}, { status: "ZERO_DENOMINATOR" }), "Engagement rate", "Not available", "impressions are 0"],
    [fact("PERIOD_TOTAL", "likes", { total: "5200", posts: 1, postsLeftOut: 2 }), "Likes, lifetime total of posts published in the period", "5,200", "1 post; 2 posts left out"],
    [fact("PERIOD_CHANGE", "likes", { netChange: "-6", posts: 9, postsLeftOut: 0 }), "Likes, change during the period", "−6", "9 posts"],
    [fact("FOLLOWER_CHANGE", "followers", { netChange: "30", start: "1000", end: "1030", percent: 3, elapsedHours: 44 }), "Followers, change during the period", "+30", "from 1,000 to 1,030 in 44 h; +3%"],
    [fact("MISSING", "period_change.reposts", {}, { status: "NO_POST_HAS_A_COMPARABLE_START_AND_END" }), "Reposts, change during the period", "Not available", "no post has a comparable start and end"],
    [fact("MISSING", "impressions", {}, { status: "NOT_RETURNED" }), "Impressions", "Not available", "not provided by the source"],
  ];
  for (const [input, label, value, note] of cases) assert.deepEqual(factText(input), { label, value, note });
});

test("the reply count and its reasons carry the platform's word", () => {
  const replies = fact("SPEED", "replies", { perHour: 1, intervalHours: 4 }), gap = fact("ENGAGEMENT_RATE", "core_engagements_per_impression", {}, { status: "COMPONENT_REPLIES_NOT_RETURNED" });
  for (const platform of ["instagram", "linkedin"]) {
    assert.equal(factText(replies, platform).label, "Comments per hour");
    assert.equal(factText(fact("MISSING", "period_change.replies", {}, { status: "NO_OBSERVATION" }), platform).label, "Comments, change during the period");
    assert.equal(factText(gap, platform).note, "comments: not provided by the source");
  }
  assert.equal(factText(replies, "x").label, "Replies per hour");
  assert.equal(factText(gap, "x").note, "replies: not provided by the source");
  assert.equal(factText(replies).label, "Replies per hour");
});

test("every code the server can send has its own words", () => {
  const source = (path: string) => readFileSync(new URL(`../../../packages/${path}`, import.meta.url), "utf8");
  const quoted = (text: string) => [...text.matchAll(/"([A-Z][A-Z_]+)"/g)].map((match) => match[1]!);
  const evidence = source("identity/src/report-evidence.ts");
  const limits = [...evidence.matchAll(/limits\.add\(([^;]*)\)|new Set<string>\(\[([^\]]*)\]\)/g)].flatMap((match) => quoted(match[1] ?? match[2]!)).filter((code) => code !== "COUNTER_DECREASE");
  assert.ok(limits.length > 10);
  for (const code of new Set(limits)) assert.match(limitationText(code), /^[A-Z].*\.$/, code);
  const reports = source("domain/src/reports.ts"), identity = source("identity/src/reports.ts");
  const failures = [...quoted(/type ReportRejection = ([^;]*);/.exec(reports)![1]!), ...quoted(/type ProviderOutcome = ([^;]*);/.exec(reports)![1]!), ...quoted(/type RequestFailure = ([^;]*);/.exec(identity)![1]!)].filter((code) => code !== "COMPLETED");
  assert.ok(failures.length > 18);
  const unknown = failureOf("SOMETHING_NEW").text;
  for (const code of failures) assert.notEqual(failureOf(code).text, unknown, code);
  for (const reason of ["LIVE_DISPATCH_OFF", "RATE_CARD_MISSING", "LIMITS_UNSET", "LIMIT_REACHED"]) assert.notEqual(offText(reason), offText("AI_DISABLED"), reason);
});

test("the allowance is told as a state without an amount, and only when a limit decides it", () => {
  const told = [allowance({ status: "ON" }, 0), allowance({ status: "BUSY" }, 5), allowance({ status: "OFF", reason: "LIMIT_REACHED" }, 0), allowance({ status: "OFF", reason: "LIMIT_REACHED" }, 1)];
  assert.deepEqual(told.map((item) => item?.state), ["Room for another report", "Room, but wait for a report to finish", "Limit reached", "Limit reached"]);
  for (const item of told) assert.doesNotMatch(`${item!.state} ${item!.text}`, /\d|\$|token/i);
  assert.match(told[3]!.text, /in progress/);
  for (const reason of ["AI_DISABLED", "LIVE_DISPATCH_OFF", "OUTBOUND_HOLD", "RATE_CARD_MISSING", "LIMITS_UNSET"]) assert.equal(allowance({ status: "OFF", reason }, 0), null, reason);
});
