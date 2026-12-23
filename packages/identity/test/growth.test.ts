import assert from "node:assert/strict";
import test from "node:test";
import type pg from "pg";
import { ContractError, decodeCursor, encodeCursor } from "@ca/contracts";
import { POST_SORTS, listPostFacts, scopeOverview, type PostSort, type SortOrder } from "../src/index.js";
import { account, followers, freshDatabase, post, snapshot, user, workspace, type FixtureAccount } from "./analytics-fixture.js";

// Every expected value is worked out in the comment beside it. The range is 8 to 15 November unless a test says otherwise.
const at = (iso: string) => new Date(iso);
const day = (date: number, hour = 0) => new Date(Date.UTC(2026, 10, date, hour));
const range = { from: day(8), to: day(15), knowledgeCutoffAt: day(16) };
const manual = { source: "MANUAL" } as const;
const refused = (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR";

let pool: pg.Pool, owner: string;
test.before(async () => {
  pool = (await freshDatabase("irl_growth")).pool;
  owner = await user(pool, "growth-owner");
});
test.after(() => pool.end());
const setup = async (name: string): Promise<{ scopeId: string; own: FixtureAccount }> => { const scopeId = await workspace(pool, owner, name); return { scopeId, own: await account(pool, scopeId, "x", name) }; };
const likesOf = <T extends { metric: string }>(group: { metrics: T[] }): T => group.metrics.find((item) => item.metric === "likes")!;

test("growth since first reading covers only posts the strict change cannot, and the chart ends at the headline", async () => {
  const { scopeId, own } = await setup("since-first");
  // Strict: read on the 7th (100) and the 14th (160), so +60 over the range.
  const strict = await post(pool, own, day(1));
  await snapshot(pool, own, strict, day(3), { likes: "40" });
  await snapshot(pool, own, strict, day(7), { likes: "100" });
  await snapshot(pool, own, strict, day(10), { likes: "130" });
  await snapshot(pool, own, strict, day(14), { likes: "160" });
  // First read inside the range: 10 -> 25 -> 40, so +30 since first reading, whether the post is old or new.
  const old = await post(pool, own, day(2));
  await snapshot(pool, own, old, day(9), { likes: "10" });
  await snapshot(pool, own, old, day(11), { likes: "25" });
  await snapshot(pool, own, old, day(13), { likes: "40" });
  // The latest reading is rounded, so the last exact one (7) is used: 9 -> 7 = -2.
  const fell = await post(pool, own, day(9));
  await snapshot(pool, own, fell, day(10), { likes: "9" });
  await snapshot(pool, own, fell, day(12), { likes: "7" });
  await snapshot(pool, own, fell, day(13), { likes: { approx: "1.2K" } });
  // One reading; two sources; never an exact value.
  await snapshot(pool, own, await post(pool, own, day(9)), day(10), { likes: "500" });
  const mixed = await post(pool, own, day(9));
  await snapshot(pool, own, mixed, day(10), { likes: "1" });
  await snapshot(pool, own, mixed, day(11), { likes: "900" }, manual);
  await snapshot(pool, own, await post(pool, own, day(9)), day(10), { likes: { approx: "3K" } });

  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, ...range });
  const strictLikes = likesOf(overview.windowChange[0]!);
  assert.deepEqual([strictLikes.netChange, strictLikes.postsWithChange], ["60", 1]);
  const first = likesOf(overview.growthSinceFirst[0]!);
  assert.deepEqual([first.netChange, first.postsWithChange, first.postsDecreased, first.postsReadBeforeRange], ["28", 2, 1, 1], "30 - 2; the strict post is not counted again");
  assert.deepEqual(first.excluded, { ONE_READING: 1, INCOMPATIBLE_SOURCE: 1, NO_EXACT_OBSERVATION: 1 });
  assert.deepEqual([first.firstObservedRange, first.lastObservedRange], [{ min: day(9).toISOString(), max: day(10).toISOString() }, { min: day(12).toISOString(), max: day(13).toISOString() }]);
  assert.deepEqual(overview.tracked, { posts: 6, postsWithReading: 6 });

  // The default line is the one most posts support: two posts since first reading against one over the range.
  assert.deepEqual([overview.growthSeries!.basis, overview.growthSeries!.metric, overview.growthSeries!.posts], ["sinceFirst", "likes", 2]);
  // 9th 0; 10th 0; 11th +15; 12th +13; 13th +28.
  assert.deepEqual(overview.growthSeries!.points.map((point) => [point.at.slice(8, 10), point.change]), [["09", "0"], ["10", "0"], ["11", "15"], ["12", "13"], ["13", "28"]]);
  const line = (await scopeOverview(pool, { actorUserId: owner, scopeId, ...range, chart: { platform: "x", metric: "likes", basis: "window" } })).growthSeries!;
  // From the reading at the range start (7th): +30 on the 10th, +60 on the 14th. The reading on the 3rd plays no part.
  assert.deepEqual([line.basis, line.points.map((point) => [point.at.slice(8, 10), point.change])], ["window", [["07", "0"], ["10", "30"], ["14", "60"]]]);
  // A knowledge cutoff before the last readings were learned leaves them out.
  const earlier = await scopeOverview(pool, { actorUserId: owner, scopeId, ...range, knowledgeCutoffAt: day(11) });
  assert.equal(likesOf(earlier.growthSinceFirst[0]!).netChange, "15");
});

test("a chart line is thinned without losing its end, and uses one reading per instant", async () => {
  const { scopeId, own } = await setup("long-line");
  const id = await post(pool, own, day(8));
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     SELECT gen_random_uuid(), $1, $2, $3, $4, $5, 'long-' || n, $6::timestamptz + n * interval '10 minutes', $6::timestamptz + n * interval '10 minutes', 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', 'official', 'v1', 'EXACT', jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', n::text)), n FROM generate_series(1, 900) n`,
    [scopeId, own.id, id, own.bindings.OFFICIAL, own.run, day(8)]);
  const { growthSeries } = await scopeOverview(pool, { actorUserId: owner, scopeId, ...range });
  assert.equal(growthSeries!.readingTimes, 900);
  assert.ok(growthSeries!.points.length <= 240, `${growthSeries!.points.length} points`);
  assert.equal(growthSeries!.points.at(-1)!.change, "899", "900 - 1");
});

test("the previous period is read as of its own end and compared only when both sides are covered", async () => {
  const { scopeId, own } = await setup("previous");
  // Now: 100 + 200 + 50 = 350 from three posts.
  for (const [date, likes] of [[9, "100"], [10, "200"], [11, "50"]] as const) await snapshot(pool, own, await post(pool, own, day(date)), day(date, 12), { likes });
  // Before (1 to 8 November): 120 + 80 = 200 as read by the 8th. The later 9,999 belongs to a time after that period.
  const early = await post(pool, own, day(2));
  await snapshot(pool, own, early, day(5), { likes: "120" });
  await snapshot(pool, own, early, day(14), { likes: "9999" });
  await snapshot(pool, own, await post(pool, own, day(3)), day(6), { likes: "80", replies: "1" });
  // A post published exactly at the range start is in this period only.
  await snapshot(pool, own, await post(pool, own, day(8)), day(8, 1), { likes: "0" });
  for (const [date, value] of [[1, "1000"], [7, "1040"], [8, "1050"], [15, "1110"]] as const) await followers(pool, own, day(date), value);

  const seen = (await scopeOverview(pool, { actorUserId: owner, scopeId, ...range })).previousPeriod;
  assert.deepEqual(seen.window, { from: day(1).toISOString(), to: "2026-11-07T23:59:59.999Z" });
  assert.deepEqual(seen.totals[0]!.posts, { current: 4, previous: 2 });
  // (350 - 200) / 200 = +75%.
  assert.deepEqual(likesOf(seen.totals[0]!), { metric: "likes", current: { value: "350", coverage: 1 }, previous: { value: "200", coverage: 1 }, status: "AVAILABLE", changePercent: 75 });
  // One of two earlier posts has replies and none now: nothing to compare.
  const replies = seen.totals[0]!.metrics.find((item) => item.metric === "replies")!;
  assert.deepEqual([replies.status, replies.changePercent, replies.previous], ["NO_CURRENT_VALUE", null, { value: "1", coverage: 0.5 }]);
  // Followers: 1050 -> 1110 = +60 over all 7 days; before, 1000 -> 1040 = +40 over 6 of 7 days (0.8571). (60 - 40) / 40 = +50%.
  assert.deepEqual(seen.followers, [{ accountId: own.id, current: { value: "60", coverage: 1 }, previous: { value: "40", coverage: 0.8571 }, status: "AVAILABLE", changePercent: 50 }]);

  // Two more earlier posts without a reading drop coverage to 2 of 4: the totals stay, the percentage does not.
  await post(pool, own, day(4));
  await post(pool, own, day(5));
  const thin = likesOf((await scopeOverview(pool, { actorUserId: owner, scopeId, ...range })).previousPeriod.totals[0]!);
  assert.deepEqual([thin.previous, thin.status, thin.changePercent], [{ value: "200", coverage: 0.5 }, "PREVIOUS_COVERAGE_TOO_LOW", null]);
  // Collection starts on 5 November. An account kept by hand is not limited by that (decision 0028), so nothing changes.
  await pool.query("UPDATE scope_accounts SET eligible_posts_since = $2 WHERE id = $1", [own.id, day(5)]);
  assert.equal(likesOf((await scopeOverview(pool, { actorUserId: owner, scopeId, ...range })).previousPeriod.totals[0]!).status, "PREVIOUS_COVERAGE_TOO_LOW");
  // Once posts are collected, those from before the start are missing from the earlier period unless somebody typed them in.
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) VALUES (gen_random_uuid(), $1, $2, 'collected-1', $3, $3, 'OFFICIAL_API')", [scopeId, own.id, day(9)]);
  assert.equal(likesOf((await scopeOverview(pool, { actorUserId: owner, scopeId, ...range })).previousPeriod.totals[0]!).status, "PREVIOUS_NOT_TRACKED");
  // Before the year 2000 there is no earlier period at all, and that is not an error.
  assert.deepEqual((await scopeOverview(pool, { actorUserId: owner, scopeId, from: at("2000-01-02T00:00:00Z"), to: at("2000-06-01T00:00:00Z"), knowledgeCutoffAt: day(16) })).previousPeriod.totals, []);
});

test("every sort walks all posts once across pages, ties newest first, missing values last and never as 0", async () => {
  const { scopeId, own } = await setup("sorting");
  const other = await account(pool, scopeId, "linkedin", "sorting-li");
  const made: Record<string, string> = {};
  const add = async (name: string, hour: number, first: Record<string, string>, last: Record<string, string | { approx: string }> | null, who = own) => {
    made[name] = await post(pool, who, day(9, hour));
    if (Object.keys(first).length) await snapshot(pool, who, made[name]!, day(10), first);
    if (last) await snapshot(pool, who, made[name]!, day(12), last);
  };
  await add("a", 1, { likes: "10", replies: "0", reposts: "0", impressions: "100" }, { likes: "50", replies: "0", reposts: "0", impressions: "1000" }); // +40, 5%
  await add("b", 2, { likes: "50" }, { likes: "50" }); // tie with a on likes; growth 0
  await add("c", 3, { likes: "0", replies: "0", reposts: "0", impressions: "50" }, null); // measured 0; one reading; 0%
  await add("d", 4, {}, null); // never read
  await add("e", 5, { likes: "9007199254740993", replies: "0", reposts: "0", impressions: "0" }, null); // above 2^53; no rate over 0
  await add("f", 6, { likes: "9007199254740992" }, null);
  await add("g", 7, { likes: "70", replies: "0", reposts: "0", impressions: "1400" }, { likes: { approx: "1.2K" } }); // the older 70 is used; 5%, a tie with a
  await add("h", 8, { likes: "30" }, { likes: "20" }, other); // -10; LinkedIn has no core definition
  await add("i", 9, {}, null); // never read

  const walk = async (sort: PostSort, order: SortOrder, limit: number) => {
    const names: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, sort, order, limit, ...(cursor ? { cursor } : {}) });
      names.push(...page.items.map((item) => Object.keys(made).find((name) => made[name] === item.postId)!));
      cursor = page.nextCursor;
    } while (cursor);
    return names.join("");
  };
  const expected: Array<[PostSort, SortOrder, string]> = [
    ["published", "desc", "ihgfedcba"], ["published", "asc", "abcdefghi"],
    // likes: e 2^53+1, f 2^53, g 70, b and a 50 (b is newer), h 20, c 0, then the never-read i and d.
    ["likes", "desc", "efgbahcid"], ["likes", "asc", "chbagfeid"],
    // rate: g and a 5% (g is newer), c 0%, then everything without a rate, newest first.
    ["engagement_rate", "desc", "gacihfedb"], ["engagement_rate", "asc", "cgaihfedb"],
    // growth: a +40, b 0, h -10, then everything with fewer than two exact readings.
    ["growth.likes", "desc", "abhigfedc"], ["growth.likes", "asc", "hbaigfedc"],
  ];
  for (const [sort, order, names] of expected) for (const limit of [1, 2, 4, 50]) assert.equal(await walk(sort, order, limit), names, `${sort} ${order}, pages of ${limit}`);
  // Every other sort also returns each post exactly once.
  for (const sort of POST_SORTS) for (const order of ["asc", "desc"] as const) assert.equal([...await walk(sort, order, 2)].sort().join(""), "abcdefghi", `${sort} ${order}`);

  const list = await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, sort: "likes" });
  const g = list.items.find((item) => item.postId === made.g)!;
  assert.deepEqual([g.metrics.likes, g.olderReadings, g.engagementRate.percent, g.engagementRate.observedAt], [{ value: "70", reason: null, display: "1.2K" }, { likes: day(10).toISOString(), impressions: day(10).toISOString(), replies: day(10).toISOString(), reposts: day(10).toISOString(), core_engagements: day(10).toISOString() }, 5, day(10).toISOString()]);
  const byName = (name: string) => list.items.find((item) => item.postId === made[name])!;
  assert.deepEqual([byName("a").growthSinceFirst.likes, byName("c").growthSinceFirst.likes.reason, byName("d").growthSinceFirst.likes.reason], [{ change: "40", reason: null, firstObservedAt: day(10).toISOString(), lastObservedAt: day(12).toISOString() }, "ONE_READING", "NO_EXACT_OBSERVATION"]);
  assert.deepEqual([byName("e").engagementRate.reason, byName("d").metrics.likes.value, byName("d").metrics.likes.reason], ["ZERO_DENOMINATOR", null, "NO_OBSERVATION"]);

  // A cursor belongs to one ordering, and its contents are checked before they reach the database.
  const cursor = (await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, sort: "likes", limit: 2 })).nextCursor!;
  const list2 = (extra: object) => listPostFacts(pool, { actorUserId: owner, scopeId, ...range, limit: 2, ...extra });
  await assert.rejects(() => list2({ sort: "replies", cursor }), refused);
  await assert.rejects(() => list2({ sort: "likes", order: "asc", cursor }), refused);
  await assert.rejects(() => list2({ cursor }), refused);
  for (const value of ["1; DROP TABLE posts", "NaN", "1e9", "x"]) await assert.rejects(() => list2({ sort: "likes", cursor: encodeCursor({ ...decodeCursor(cursor), sort: `posts|likes|desc|${value}|${day(9).toISOString()}` }) }), refused, value);
});

test("search finds a name, text, link or platform id literally, and filters by platform and account", async () => {
  const { scopeId, own } = await setup("search");
  const li = await account(pool, scopeId, "linkedin", "search-li");
  const named = async (who: FixtureAccount, hour: number, values: { name: string; url?: string; external?: string; text?: string }) => {
    const id = await post(pool, who, day(9, hour));
    await pool.query("UPDATE posts SET manual_dedup_key = $2, canonical_url = $3, external_post_id = $4, content_metadata = $5 WHERE id = $1", [id, values.name, values.url ?? null, values.external ?? null, JSON.stringify(values.text ? { text: values.text } : {})]);
    return id;
  };
  const sale = await named(own, 1, { name: "Summer SALE 50% off", url: "https://x.com/me/status/1234567890", external: "1234567890" });
  const plain = await named(own, 2, { name: "summer_plans", text: "Nothing about discounts here" });
  const linked = await named(li, 3, { name: "Hiring", url: "https://www.linkedin.com/posts/me_hiring-1" });
  const undated = await post(pool, own, null);
  await pool.query("UPDATE posts SET manual_dedup_key = 'summer without a date' WHERE id = $1", [undated]);
  const found = async (extra: { search?: string; platform?: string; accountId?: string }) => (await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, order: "asc", ...extra })).items.map((item) => item.postId);
  assert.deepEqual(await found({ search: "  summer " }), [sale, plain]);
  assert.deepEqual(await found({ search: "50%" }), [sale], "% is not a wildcard");
  assert.deepEqual(await found({ search: "summer_" }), [plain], "_ is not a wildcard");
  assert.deepEqual(await found({ search: "DISCOUNTS" }), [plain]);
  assert.deepEqual(await found({ search: "https://x.com/me/status/1234567890?s=20" }), [sale]);
  assert.deepEqual(await found({ search: "https://twitter.com/i/web/status/1234567890" }), [sale], "the platform id is enough");
  assert.deepEqual(await found({ search: "http://linkedin.com/posts/me_hiring-1/" }), [linked]);
  assert.deepEqual(await found({ search: "'; DROP TABLE posts; --" }), []);
  assert.deepEqual(await found({ platform: "linkedin" }), [linked]);
  assert.deepEqual(await found({ accountId: own.id, search: "hiring" }), []);
  assert.deepEqual((await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, search: "summer" })).undated.items.map((item) => item.postId), [undated]);
  assert.equal((await listPostFacts(pool, { actorUserId: owner, scopeId, ...range, search: "hiring" })).undated.total, 0);
  await assert.rejects(() => found({ search: "x".repeat(201) }), refused);
});
