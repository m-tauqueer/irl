import assert from "node:assert/strict";
import test from "node:test";
import type pg from "pg";
import { withTransaction } from "@ca/database";
import { readCounts } from "@ca/domain";
import {
  addFollowerReading, addPostReading, correctFollowerReading, correctPostReading, createManualPost, editManualPost, exportCsv, listPostFacts, loadPostAnalytics, loadReportEvidence, parseImportCsv,
  removeManualPost, reportChoices, scopeOverview, withdrawFollowerReading, withdrawPostReading,
} from "../src/index.js";
import { account, freshDatabase, user, workspace } from "./analytics-fixture.js";

// What was corrected or taken back by hand must also be gone from "latest exact value" and "growth since first reading".
const day = (date: number, hour = 0) => new Date(Date.UTC(2026, 10, date, hour));
let pool: pg.Pool, owner: string, keys = 0;
test.before(async () => { pool = (await freshDatabase("irl_revisions")).pool; owner = await user(pool, "revision-owner"); });
test.after(() => pool.end());

async function setup(name: string, platform = "x") {
  const scopeId = await workspace(pool, owner, name);
  const own = await account(pool, scopeId, platform, name);
  const who = { actorUserId: owner, scopeId };
  const key = () => `r-${keys += 1}`;
  const make = async (title: string, on = own, date = 8): Promise<string> => (await createManualPost(pool, { ...who, accountId: on.id, dedupKey: title, publishedAt: day(date).toISOString() })).postId;
  const read = async (postId: string, at: Date, values: Record<string, string>) => (await addPostReading(pool, { ...who, postId, observedAt: at.toISOString(), observationKey: key(), metrics: readCounts(values) })).snapshotId;
  const correct = async (postId: string, snapshotId: string, values: Record<string, string>) => (await correctPostReading(pool, { ...who, postId, snapshotId, observationKey: key(), metrics: readCounts(values) })).snapshotId;
  const withdraw = async (postId: string, snapshotId: string) => { await withdrawPostReading(pool, { ...who, postId, snapshotId }); };
  const window = (cutoff = new Date()) => ({ ...who, from: day(7), to: day(20), knowledgeCutoffAt: cutoff });
  const list = async (cutoff?: Date) => (await listPostFacts(pool, { ...window(cutoff), sort: "growth.likes" })).items;
  return { scopeId, own, who, key, make, read, correct, withdraw, window, list };
}
const likes = <T extends { metric: string }>(metrics: T[]): T => metrics.find((item) => item.metric === "likes")!;

test("withdrawing the newest reading brings the one before it back, in every figure", async () => {
  const s = await setup("withdraw-last");
  const id = await s.make("three readings");
  const first = await s.read(id, day(9), { likes: "10", replies: "1", reposts: "0", impressions: "100" });
  await s.read(id, day(11), { likes: "25", replies: "3", reposts: "2", impressions: "300" });
  const last = await s.read(id, day(13), { likes: "900", replies: "9", reposts: "9", impressions: "1000" });
  const figures = async (cutoff?: Date) => {
    const [item] = await s.list(cutoff);
    const overview = await scopeOverview(pool, { ...s.window(cutoff), chart: { metric: "likes" } });
    const post = await loadPostAnalytics(pool, { ...s.who, postId: id, asOf: day(20), knowledgeCutoffAt: cutoff ?? new Date() });
    return { value: item!.metrics.likes.value, post: post.metrics.likes.value, total: likes(overview.lifetime[0]!.metrics).total, growth: item!.growthSinceFirst.likes.change, since: likes(overview.growthSinceFirst[0]!.metrics).netChange, line: overview.growthSeries?.points.at(-1)?.change ?? null, rate: item!.engagementRate.percent, older: item!.olderReadings };
  };
  // 900 - 10; (900 + 9 + 9) / 1000.
  assert.deepEqual(await figures(), { value: "900", post: "900", total: "900", growth: "890", since: "890", line: "890", rate: 91.8, older: {} });
  const before = new Date();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await s.withdraw(id, last);
  // The reading of the 11th applies again: 25 - 10, (25 + 3 + 2) / 300. It is the newest one now, so nothing is "older".
  const after = { value: "25", post: "25", total: "25", growth: "15", since: "15", line: "15", rate: 10, older: {} };
  assert.deepEqual(await figures(), after);
  // A replay from before the withdrawal still knows the 900.
  assert.equal((await figures(before)).value, "900");
  // Withdrawing the first reading moves the start: one reading is left, so there is no growth, and not a growth of 25.
  await s.withdraw(id, first);
  assert.deepEqual(await figures(), { ...after, growth: null, since: null, line: null });
  const alone = likes((await scopeOverview(pool, s.window())).growthSinceFirst[0]!.metrics);
  assert.deepEqual([alone.reason, alone.excluded], ["NO_POST_HAS_TWO_READINGS_IN_RANGE", { ONE_READING: 1 }]);
});

test("a correction changes the first and the latest value, and a correction withdrawn does not revive the original", async () => {
  const s = await setup("corrections");
  const id = await s.make("typed wrong");
  const first = await s.read(id, day(9), { likes: "100" });
  const last = await s.read(id, day(12), { likes: "60" });
  assert.equal((await s.list())[0]!.growthSinceFirst.likes.change, "-40");
  // 100 was meant to be 10: 60 - 10.
  const fixed = await s.correct(id, first, { likes: "10" });
  assert.equal((await s.list())[0]!.growthSinceFirst.likes.change, "50");
  // The latest one becomes rounded: the corrected 10 is the only exact value left, with its own time.
  const rounded = await s.correct(id, last, { likes: "1.2K" });
  let [item] = await s.list();
  assert.deepEqual([item!.metrics.likes, item!.olderReadings.likes, item!.growthSinceFirst.likes.reason], [{ value: "10", reason: null, display: "1.2K" }, day(9).toISOString(), "ONE_READING"]);
  // Taking the correction back ends that reading; the 100 it replaced does not return.
  await s.withdraw(id, fixed);
  [item] = await s.list();
  assert.deepEqual([item!.metrics.likes, item!.growthSinceFirst.likes.reason], [{ value: null, reason: "APPROXIMATE", display: "1.2K" }, "NO_EXACT_OBSERVATION"]);
  await s.withdraw(id, rounded);
  const overview = await scopeOverview(pool, s.window());
  assert.deepEqual([(await s.list())[0]!.metrics.likes.reason, overview.tracked, likes(overview.lifetime[0]!.metrics).total, overview.growthSeries], ["NO_OBSERVATION", { posts: 1, postsWithReading: 0 }, null, null], "a post with only withdrawn readings was not counted yet");
  assert.deepEqual([overview.windowChange[0]!.posts, overview.growthSinceFirst[0]!.posts], [0, 0], "it was not read in the range either");
  assert.equal((await reportChoices(pool, s.who)).posts[0]!.reason, "NO_EXACT_COUNT");
});

test("a withdrawn start leaves the strict change to the reading before it, or to none", async () => {
  const s = await setup("strict");
  const id = await s.make("read before the range", s.own, 1);
  await s.read(id, day(3), { likes: "5" });
  const start = await s.read(id, day(6), { likes: "50" });
  await s.read(id, day(10), { likes: "80" });
  const strict = async () => likes((await scopeOverview(pool, s.window())).windowChange[0]!.metrics);
  assert.equal((await strict()).netChange, "30");
  await s.withdraw(id, start);
  assert.equal((await strict()).netChange, "75", "80 - 5");
});

test("a post whose only reading in the range was withdrawn was not read in the range: no change, not a change of 0", async () => {
  const s = await setup("not-read");
  const id = await s.make("read once before", s.own, 1);
  await s.read(id, day(5), { likes: "100", replies: "4", reposts: "1", impressions: "900" });
  const later = await s.read(id, day(9), { likes: "100", replies: "4", reposts: "1", impressions: "900" });
  // Two equal readings are a measured change of 0.
  let overview = await scopeOverview(pool, s.window());
  assert.deepEqual([likes(overview.windowChange[0]!.metrics).netChange, overview.windowChange[0]!.posts], ["0", 1]);
  await s.withdraw(id, later);
  overview = await scopeOverview(pool, s.window());
  const change = likes(overview.windowChange[0]!.metrics), since = likes(overview.growthSinceFirst[0]!.metrics);
  assert.deepEqual([overview.windowChange[0]!.posts, change.status, change.netChange, change.postsWithChange, change.reason], [0, "UNAVAILABLE", null, 0, "NO_POSTS_OBSERVED_IN_WINDOW"]);
  assert.deepEqual([overview.growthSinceFirst[0]!.posts, since.netChange, since.postsReadBeforeRange, overview.growthSeries], [0, null, 0, null]);
  // The same holds for an AI report about the period: no change of 0 is offered as evidence.
  const { result } = await withTransaction(pool, (client) => loadReportEvidence(client, { scopeId: s.scopeId, subject: { type: "account_period", accountId: s.own.id, from: "2026-11-07", to: "2026-11-20" }, now: new Date() }));
  if (result.ok) assert.equal(result.bundle.facts.some((fact) => fact.kind === "PERIOD_CHANGE"), false);
  else assert.equal(result.reason, "NO_EVIDENCE");
  // The period before: the withdrawn value is not in its total either.
  const old = await s.make("published in the period before", s.own, 2);
  await s.withdraw(old, await s.read(old, day(4), { likes: "77" }));
  const before = likes((await scopeOverview(pool, { ...s.window(), from: day(8), to: day(15) })).previousPeriod.totals[0]!.metrics);
  assert.deepEqual([before.previous.value, before.changePercent], ["100", null], "only the first post has a value there");
});

test("a post from years ago, typed in today, brings its count and nothing invented", async () => {
  const s = await setup("years-ago");
  // Published in 2023; collection for this account starts in 2026. Every other post is from the range.
  const make = async (title: string, publishedAt: string) => (await createManualPost(pool, { ...s.who, accountId: s.own.id, dedupKey: title, publishedAt })).postId;
  const old = await make("from 2023", "2023-03-01T12:00:00Z");
  for (let index = 0; index < 11; index += 1) { const id = await s.make(`recent ${index}`); await s.read(id, day(9), { likes: String(10 + index) }); }
  await s.read(old, day(10), { likes: "5000", replies: "10", reposts: "5", impressions: "90000" });
  const post = async () => (await loadPostAnalytics(pool, { ...s.who, postId: old, asOf: day(20), knowledgeCutoffAt: new Date() })).metrics.likes;
  let overview = await scopeOverview(pool, s.window());
  // One reading is a count: 5,000 is no growth, no speed, and no part of the totals of posts published in the range.
  assert.deepEqual([likes(overview.growthSinceFirst[0]!.metrics).netChange, likes(overview.growthSinceFirst[0]!.metrics).excluded, overview.growthSeries], [null, { ONE_READING: 12 }, null]);
  assert.deepEqual([likes(overview.lifetime[0]!.metrics).total, overview.lifetime[0]!.posts], ["165", 11], "10 + 11 + ... + 20");
  assert.equal(likes(overview.windowChange[0]!.metrics).netChange, null);
  // It has no earlier posts to be compared with, and no recent post is compared with it.
  let facts = await post();
  assert.deepEqual([facts.velocity.perHour, facts.cohort.candidateCount, facts.cohort.relativeMultiplier], [null, 0, null]);
  const recent = await loadPostAnalytics(pool, { ...s.who, postId: (await listPostFacts(pool, { ...s.window(), limit: 1 })).items[0]!.postId, asOf: day(20), knowledgeCutoffAt: new Date() });
  assert.equal(recent.metrics.likes.cohort.references.some((reference) => reference.postId === old), false);
  // A second reading four days later: +20, and 20 / 96 h.
  await s.read(old, day(14), { likes: "5020", replies: "10", reposts: "5", impressions: "90100" });
  overview = await scopeOverview(pool, { ...s.window(), chart: { metric: "likes" } });
  facts = await post();
  assert.deepEqual([likes(overview.growthSinceFirst[0]!.metrics).netChange, overview.growthSeries!.points.map((point) => point.change), facts.velocity.perHour], ["20", ["0", "20"], 0.2083]);
  // Read before the next range: the strict change takes over, and since-first leaves it out.
  await s.read(old, day(18), { likes: "5050" });
  const next = await scopeOverview(pool, { ...s.window(), from: day(15) });
  assert.deepEqual([likes(next.windowChange[0]!.metrics).netChange, likes(next.growthSinceFirst[0]!.metrics).netChange, likes(next.growthSinceFirst[0]!.metrics).postsReadBeforeRange], ["30", null, 1]);
  // It is listed in the range it was published in, not among this range's posts, and it can be exported and explained.
  assert.equal((await s.list()).some((item) => item.postId === old), false);
  const then = await listPostFacts(pool, { ...s.who, from: new Date("2023-02-01T00:00:00Z"), to: new Date("2023-04-01T00:00:00Z"), knowledgeCutoffAt: new Date() });
  assert.deepEqual(then.items.map((item) => [item.postId, item.metrics.likes.value, item.metrics.likes.reason]), [[old, null, "NO_OBSERVATION"]], "nobody had read it in 2023");
  let text = "";
  for await (const part of exportCsv(pool, { ...s.who, file: "posts" })) text += part;
  assert.match(text, new RegExp(`"${old}".*"2023-03-01T12:00:00.000Z"`));
  assert.equal((await reportChoices(pool, s.who)).posts.find((choice) => choice.id === old)!.reason, null);
});

test("a removed post is in no list, total, ranking or CSV file; an edited one is found by its new name, link and text", async () => {
  const s = await setup("removed");
  const kept = await s.make("first name"), gone = await s.make("to be removed");
  for (const [id, value] of [[kept, "3"], [gone, "7000"]] as const) { await s.read(id, day(9), { likes: "1" }); await s.read(id, day(10), { likes: value }); }
  await editManualPost(pool, { ...s.who, postId: kept, changes: { name: "second name", url: "https://x.com/me/status/77?s=20", text: "Glaze recipe, step one" } });
  await removeManualPost(pool, { ...s.who, postId: gone });
  const found = async (search: string) => (await listPostFacts(pool, { ...s.window(), search })).items.map((item) => item.postId);
  assert.deepEqual([await found("second name"), await found("https://www.x.com/me/status/77"), await found("GLAZE recipe"), await found("first name"), await found("to be removed")], [[kept], [kept], [kept], [], []]);
  const overview = await scopeOverview(pool, s.window());
  assert.deepEqual([likes(overview.lifetime[0]!.metrics).total, likes(overview.growthSinceFirst[0]!.metrics).netChange, overview.growthSeries!.points.at(-1)!.change, overview.tracked.posts], ["3", "2", "2", 1]);
  assert.deepEqual((await reportChoices(pool, s.who)).posts.map((post) => post.id), [kept]);
  // More than one page of a removed post's readings must not end the file early.
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     SELECT gen_random_uuid(), $1, $2, $3, $4, $5, 'gone-' || n, $6::timestamptz + n * interval '1 minute', now(), 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'v1', 'EXACT', '{"likes":{"availability":"PRESENT","quality":"EXACT","value":"7000"}}', 7000 FROM generate_series(1, 2500) n`,
    [s.scopeId, s.own.id, gone, s.own.bindings.MANUAL, s.own.run, day(9)]);
  const wrong = await s.read(kept, day(11), { likes: "44" });
  await s.withdraw(kept, wrong);
  const file = async (name: "posts" | "readings") => { let text = ""; for await (const part of exportCsv(pool, { ...s.who, file: name })) text += part; const [header, ...rows] = parseImportCsv(text.slice(1)); return rows.map((row) => Object.fromEntries(header!.map((cell, index) => [cell, row[index]!]))); };
  assert.deepEqual((await file("posts")).map((row) => [row.post_id, row.name, row.text, row.likes]), [[kept, "second name", "Glaze recipe, step one", "3"]]);
  assert.deepEqual((await file("readings")).map((row) => [row.likes, row.state]).sort(), [["1", "current"], ["3", "current"], ["44", "withdrawn"]]);
});

test("Instagram: views are totalled, reach never is, and neither stands in for impressions", async () => {
  const s = await setup("ig", "instagram");
  for (const [title, reach] of [["one", "400"], ["two", "300"]] as const) {
    const id = await s.make(title);
    await s.read(id, day(9), { likes: "1", views: "100", reach: "90" });
    await s.read(id, day(10), { likes: "5", views: "1000", reach });
  }
  const overview = await scopeOverview(pool, s.window());
  const names = overview.lifetime[0]!.metrics.map((item) => item.metric);
  assert.ok(names.includes("views") && !names.includes("reach") && !names.includes("impressions"), names.join());
  assert.equal(overview.lifetime[0]!.metrics.find((item) => item.metric === "views")!.total, "2000");
  assert.equal(overview.growthSinceFirst[0]!.metrics.find((item) => item.metric === "views")!.netChange, "1800");
  assert.equal(overview.lifetime[0]!.weightedEngagementRate.percent, null);
  for (const part of [overview.windowChange, overview.growthSinceFirst, overview.previousPeriod.totals]) assert.doesNotMatch(JSON.stringify(part), /"reach"/);
  // One post's own reach can still be read and sorted by.
  const byReach = await listPostFacts(pool, { ...s.window(), sort: "reach" });
  assert.deepEqual(byReach.items.map((item) => [item.metrics.reach.value, item.metrics.views.value, item.metrics.impressions.value]), [["400", "1000", null], ["300", "1000", null]]);
});

test("corrected and withdrawn follower counts leave the change and the previous period", async () => {
  const s = await setup("fans");
  const add = async (at: Date, followers: string) => (await addFollowerReading(pool, { ...s.who, accountId: s.own.id, observedAt: at.toISOString(), observationKey: s.key(), metrics: readCounts({ followers }, ["followers"]) })).snapshotId;
  const first = await add(day(8), "100");
  await add(day(14), "150");
  const last = await add(day(19), "9000");
  const net = async () => (await scopeOverview(pool, s.window())).audience[0]!.net;
  assert.equal(await net(), "8900");
  await withdrawFollowerReading(pool, { ...s.who, accountId: s.own.id, snapshotId: last });
  assert.equal(await net(), "50");
  await correctFollowerReading(pool, { ...s.who, accountId: s.own.id, snapshotId: first, observationKey: s.key(), metrics: readCounts({ followers: "120" }, ["followers"]) });
  assert.equal(await net(), "30");
});
