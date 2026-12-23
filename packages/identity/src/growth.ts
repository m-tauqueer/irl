import type pg from "pg";
import { isOptionalMetric, summableMetrics } from "@ca/contracts";
import { PERIOD_MIN_COVERAGE, comparePeriods, roundFact, type PeriodSide, type PeriodStatus } from "@ca/domain";
import { authorize } from "./access.js";
import { POST_METRICS, metricReason, type PostMetric } from "./analytics-points.js";
import { EARLIEST_ANALYTICS_INSTANT, accountsIn, assertAnalyticsRange, boundedRead, followerWindow, lifetimeTotals, overviewWithin, startAllowanceMs, type GrowthPart, type OverviewInput, type OverviewParts, type Range } from "./overview.js";
import { EFFECTIVE, SAME_SEGMENT, metricSql, postReadings } from "./post-readings.js";

/** Most points one growth chart returns; the last reading time is always one of them. */
export const MAX_GROWTH_POINTS = 240;
const HOUR_MS = 60 * 60 * 1000;

export interface SinceFirstMetric {
  metric: PostMetric;
  status: "AVAILABLE" | "UNAVAILABLE";
  reason: string | null;
  netChange: string | null;
  postsWithChange: number;
  postsDecreased: number;
  /** Posts first read before the range. Their growth belongs to the change over the range, not here. */
  postsReadBeforeRange: number;
  excluded: Record<string, number>;
  firstObservedRange: Range;
  lastObservedRange: Range;
}
export type GrowthBasis = "window" | "sinceFirst";
export interface GrowthChoice { platform: string; metric: PostMetric; basis: GrowthBasis }
export interface GrowthSeries extends GrowthChoice {
  posts: number;
  /** Distinct reading times behind the line, and how many of them are returned. */
  readingTimes: number;
  points: Array<{ at: string; change: string }>;
}

const widen = (range: Range, at: Date): void => {
  const iso = at.toISOString();
  if (range.min === null || iso < range.min) range.min = iso;
  if (range.max === null || iso > range.max) range.max = iso;
};
const count = (counts: Record<string, number>, key: string): void => { counts[key] = (counts[key] ?? 0) + 1; };

/**
 * Growth since each post's first reading, for posts whose first exact reading is inside the range. These are the posts
 * the strict change must leave out because nothing was read at the range start, so the two figures never share a post
 * and are never added together.
 */
async function growthSinceFirst(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">, platforms: string[], observed: OverviewParts["observed"], parts: Partial<Record<PostMetric, GrowthPart[]>>) {
  const byMetric = new Map<PostMetric, Awaited<ReturnType<typeof postReadings>>>();
  for (const metric of POST_METRICS) byMetric.set(metric, await postReadings(client, { scopeId: input.scopeId, posts: observed.filter((post) => summableMetrics(post.platform).includes(metric)), metric, asOf: input.to, knowledgeCutoffAt: input.knowledgeCutoffAt, withFirst: true }));
  return platforms.map((platform) => {
    const posts = observed.filter((post) => post.platform === platform);
    return { platform, posts: posts.length, metrics: summableMetrics(platform).map((metric): SinceFirstMetric => {
      const result: SinceFirstMetric = { metric, status: "UNAVAILABLE", reason: posts.length === 0 ? "NO_POSTS_OBSERVED_IN_WINDOW" : "NO_POST_HAS_TWO_READINGS_IN_RANGE", netChange: null, postsWithChange: 0, postsDecreased: 0, postsReadBeforeRange: 0, excluded: {}, firstObservedRange: { min: null, max: null }, lastObservedRange: { min: null, max: null } };
      let total = 0n;
      for (const { postId, latest } of posts) {
        const reading = byMetric.get(metric)!.get(postId);
        // The exact value may be missing altogether or be from before the range; the newest reading says why.
        if (!reading || reading.last.observedAt.getTime() <= input.from.getTime()) { count(result.excluded, `END_${metricReason(latest, metric, platform)}`); continue; }
        const { first, last } = reading;
        if ((first ?? last).observedAt.getTime() <= input.from.getTime()) { result.postsReadBeforeRange += 1; continue; }
        if (!first) { count(result.excluded, reading.otherSourceBefore ? "INCOMPATIBLE_SOURCE" : "ONE_READING"); continue; }
        const change = BigInt(last.value) - BigInt(first.value);
        if (change < 0n) result.postsDecreased += 1;
        total += change;
        result.postsWithChange += 1;
        widen(result.firstObservedRange, first.observedAt);
        widen(result.lastObservedRange, last.observedAt);
        (parts[metric] ??= []).push({ postId, platform, start: { value: first.value, observedAt: first.observedAt }, end: { value: last.value, observedAt: last.observedAt, snapshotId: last.snapshotId } });
      }
      if (result.postsWithChange > 0) Object.assign(result, { status: "AVAILABLE", reason: null, netChange: total.toString() });
      return result;
    }).filter((item) => item.netChange !== null || !isOptionalMetric(item.metric)) };
  });
}

/**
 * Measured change so far at each reading time: the sum of the differences between neighbouring exact readings of the
 * same post and source. It ends at the headline figure because it uses the same posts, first readings and last readings.
 */
async function growthSeries(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">, choice: GrowthChoice, parts: GrowthPart[]): Promise<GrowthSeries> {
  const value = metricSql("s", choice.metric, "part.platform");
  const rows = await client.query<{ observed_at: Date; change: string; total: number }>(
    `WITH part AS (SELECT * FROM unnest($2::uuid[], $3::timestamptz[], $4::numeric[], $5::uuid[]) AS part(post_id, start_at, start_value, end_id) CROSS JOIN (SELECT $6::text AS platform) chosen),
     readings AS (
       SELECT DISTINCT ON (part.post_id, s.observed_at) part.post_id, part.start_value, s.observed_at, ${value} AS value
       FROM part JOIN post_snapshots last ON last.id = part.end_id AND last.scope_id = $1
       JOIN post_snapshots s ON s.post_id = part.post_id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$7", "$8")}
         AND s.observed_at > part.start_at AND s.observed_at <= last.observed_at AND ${SAME_SEGMENT("s", "last")}
       WHERE (${value}) IS NOT NULL
       ORDER BY part.post_id, s.observed_at, s.collected_at DESC, s.id DESC
     ), steps AS (
       SELECT observed_at, value - lag(value, 1, start_value) OVER (PARTITION BY post_id ORDER BY observed_at) AS step FROM readings
       UNION ALL ${choice.basis === "window" ? "SELECT max(start_at), 0 FROM part" : "SELECT start_at, 0 FROM part"}
     ), instants AS (
       SELECT observed_at, sum(sum(step)) OVER (ORDER BY observed_at) AS change, row_number() OVER (ORDER BY observed_at DESC) AS back, count(*) OVER () AS total FROM steps GROUP BY observed_at
     )
     SELECT observed_at, change::text, total::int FROM instants WHERE (back - 1) % GREATEST(1, ceil(total::numeric / ${MAX_GROWTH_POINTS})::int) = 0 ORDER BY observed_at`,
    [input.scopeId, parts.map((part) => part.postId), parts.map((part) => part.start.observedAt), parts.map((part) => part.start.value), parts.map((part) => part.end.snapshotId), choice.platform, input.to, input.knowledgeCutoffAt],
  );
  return { ...choice, posts: parts.length, readingTimes: rows.rows[0]?.total ?? 0, points: rows.rows.map((row) => ({ at: row.observed_at.toISOString(), change: row.change })) };
}

/** The asked-for line when it can be measured; otherwise one that moved, the range before first readings, then the count most posts support. */
function chooseSeries(asked: Partial<GrowthChoice>, parts: Record<GrowthBasis, Partial<Record<PostMetric, GrowthPart[]>>>): { choice: GrowthChoice; parts: GrowthPart[] } | null {
  const found: Array<{ choice: GrowthChoice; parts: GrowthPart[] }> = [];
  for (const basis of ["window", "sinceFirst"] as const) for (const metric of POST_METRICS) {
    const all = parts[basis][metric] ?? [];
    for (const platform of [...new Set(all.map((part) => part.platform))].sort()) found.push({ choice: { platform, metric, basis }, parts: all.filter((part) => part.platform === platform) });
  }
  const fits = (item: GrowthChoice) => (["platform", "metric", "basis"] as const).filter((key) => asked[key] === item[key]).length;
  const moved = (parts: GrowthPart[]) => Number(parts.some((part) => part.start.value !== part.end.value));
  // Array sort is stable, so equal entries keep the order they were listed in.
  return found.sort((left, right) => fits(right.choice) - fits(left.choice) || moved(right.parts) - moved(left.parts) || Number(right.choice.basis === "window") - Number(left.choice.basis === "window") || right.parts.length - left.parts.length)[0] ?? null;
}

const share = (part: number, whole: number): number => whole === 0 ? 0 : roundFact(part / whole);
type Compared = { current: PeriodSide; previous: PeriodSide; status: PeriodStatus | "PREVIOUS_NOT_TRACKED" | "PREVIOUS_UNAVAILABLE"; changePercent: number | null };

/** The period of equal length before this one, read as of its own end. Coverage decides whether a percentage is shown. */
async function previousPeriod(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">, current: Awaited<ReturnType<typeof overviewWithin>>) {
  const length = input.to.getTime() - input.from.getTime();
  // The range start belongs to the current period; the previous one ends just before it.
  const window = { from: new Date(input.from.getTime() - length), to: new Date(input.from.getTime() - 1) };
  const described = { from: window.from.toISOString(), to: window.to.toISOString() };
  if (length < HOUR_MS || window.from.getTime() < EARLIEST_ANALYTICS_INSTANT) return { window: described, minimumCoverage: PERIOD_MIN_COVERAGE, totals: [], followers: [] };
  const eligible = await client.query<{ id: string; platform: string; eligible_posts_since: Date }>("SELECT id, platform, eligible_posts_since FROM scope_accounts WHERE scope_id = $1 AND id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM posts WHERE posts.account_id = scope_accounts.id AND posts.scope_id = $1 AND posts.metadata_source NOT IN ('MANUAL', 'IMPORT'))", [input.scopeId, current.selection.accounts.map((item) => item.accountId)]);
  const platforms = current.lifetime.map((group) => group.platform);
  const before = await lifetimeTotals(client, { ...input, ...window }, platforms);
  const totals = current.lifetime.map((group, index) => {
    const earlier = before[index]!;
    // Collection leaves out posts from before an account's start. One kept by hand has no such limit (decision 0028).
    const untracked = eligible.rows.some((item) => item.platform === group.platform && item.eligible_posts_since.getTime() > window.from.getTime());
    const compare = (now: PeriodSide, then: PeriodSide): Compared => {
      const result = comparePeriods(now, then);
      return { current: now, previous: then, ...(untracked && then.value !== null ? { status: "PREVIOUS_NOT_TRACKED" as const, changePercent: null } : result) };
    };
    return {
      platform: group.platform, posts: { current: group.posts, previous: earlier.posts },
      metrics: group.metrics.map((metric) => {
        // An optional count is listed only where it was recorded, so the two periods can list different ones.
        const then = earlier.metrics.find((item) => item.metric === metric.metric);
        return { metric: metric.metric, ...compare({ value: metric.total, coverage: share(metric.postsWithValue, group.posts) }, { value: then?.total ?? null, coverage: share(then?.postsWithValue ?? 0, earlier.posts) }) };
      }),
    };
  });
  const followers = [];
  for (const account of current.audience) {
    const then = await followerWindow(client, input.scopeId, account.accountId, window.from, window.to, input.knowledgeCutoffAt);
    const side = (change: { net: string | null; elapsedHours: number | null }): PeriodSide => ({ value: change.net, coverage: change.elapsedHours === null ? 0 : roundFact(change.elapsedHours * HOUR_MS / length) });
    followers.push({ accountId: account.accountId, current: side(account), previous: side(then), ...comparePeriods(side(account), side(then)) });
  }
  return { window: described, minimumCoverage: PERIOD_MIN_COVERAGE, totals, followers };
}

export const TOP_POSTS = 5;
/**
 * The posts that gained most of one count in the range, whatever their age. They come from the same readings as the
 * two figures: a post is in one of them only, and the ranking says in which.
 */
async function topGrowth(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">, choice: GrowthChoice, parts: Record<GrowthBasis, GrowthPart[]>) {
  const allowedStart = input.from.getTime() - startAllowanceMs(input.from, input.to);
  const ranked = (["window", "sinceFirst"] as const).flatMap((basis) => parts[basis].filter((part) => part.platform === choice.platform).map((part) => ({ ...part, basis, change: BigInt(part.end.value) - BigInt(part.start.value) })))
    .filter((part) => part.change > 0n)
    .sort((left, right) => left.change === right.change ? (left.postId < right.postId ? -1 : 1) : left.change > right.change ? -1 : 1)
    .slice(0, TOP_POSTS);
  const named = await client.query<{ id: string; account_id: string; external_post_id: string | null; manual_dedup_key: string | null; text: string | null; published_at: Date | null }>(
    "SELECT id, account_id, external_post_id, manual_dedup_key, content_metadata ->> 'text' AS text, published_at FROM posts WHERE scope_id = $1 AND id = ANY($2::uuid[])", [input.scopeId, ranked.map((part) => part.postId)]);
  const byId = new Map(named.rows.map((row) => [row.id, row]));
  return { platform: choice.platform, metric: choice.metric, items: ranked.map((part) => {
    const post = byId.get(part.postId)!;
    return {
      postId: part.postId, accountId: post.account_id, externalPostId: post.external_post_id, manualKey: post.manual_dedup_key, text: post.text, publishedAt: post.published_at?.toISOString() ?? null,
      basis: part.basis, change: part.change.toString(), value: part.end.value, startObservedAt: part.start.observedAt.toISOString(), endObservedAt: part.end.observedAt.toISOString(),
      startedLongBefore: part.basis === "window" && part.start.observedAt.getTime() < allowedStart,
    };
  }) };
}

/** How many posts are known here at all and how many have a reading, so an empty screen can name the next step. */
async function trackedPosts(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">): Promise<{ posts: number; postsWithReading: number }> {
  const found = await client.query<{ posts: number; read: number }>(
    `SELECT count(*)::int AS posts, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = posts.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$3")}))::int AS read
     FROM posts WHERE scope_id = $1 AND deletion_state = 'ACTIVE' AND discovered_at <= $3 AND ($2::uuid IS NULL OR account_id = $2)`,
    [input.scopeId, input.accountId ?? null, input.knowledgeCutoffAt]);
  return { posts: found.rows[0]!.posts, postsWithReading: found.rows[0]!.read };
}

/**
 * Scoped overview (METRICS.md section 10): what changed over the range, what grew since first reading, the previous
 * period, one growth line, lifetime totals and followers. Every figure is read from one database snapshot.
 */
export async function scopeOverview(pool: pg.Pool, input: OverviewInput & { chart?: Partial<GrowthChoice> }) {
  assertAnalyticsRange(input.from, input.to);
  return boundedRead(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    await accountsIn(client, input.scopeId, input.accountId ?? null);
    const parts: OverviewParts = { observed: [], window: {} };
    const base = await overviewWithin(client, input, undefined, parts);
    const firstParts: Partial<Record<PostMetric, GrowthPart[]>> = {};
    const sinceFirst = await growthSinceFirst(client, input, base.lifetime.map((group) => group.platform), parts.observed, firstParts);
    const chosen = chooseSeries(input.chart ?? {}, { window: parts.window, sinceFirst: firstParts });
    return {
      ...base,
      tracked: await trackedPosts(client, input),
      growthSinceFirst: sinceFirst,
      previousPeriod: await previousPeriod(client, input, base),
      topGrowth: chosen ? await topGrowth(client, input, chosen.choice, { window: parts.window[chosen.choice.metric] ?? [], sinceFirst: firstParts[chosen.choice.metric] ?? [] }) : null,
      growthSeries: chosen ? await growthSeries(client, input, chosen.choice, chosen.parts) : null,
    };
  });
}
