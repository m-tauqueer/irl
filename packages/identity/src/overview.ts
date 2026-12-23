import type pg from "pg";
import { ContractError, POST_COUNTERS, decodeCursor, encodeCursor, isOptionalMetric, parsePageRequest, SchemaError, summableMetrics } from "@ca/contracts";
import { ANALYTICS_ALGORITHM, ANALYTICS_FORMULAS, ANALYTICS_SCHEMA, DEFAULT_POLLING_POLICY, postCadenceMs, roundFact } from "@ca/domain";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";
import { COUNTER_COLUMNS, POST_METRICS, SNAPSHOT_COLUMNS, exactMetric, metricReason, scopedPost, type PostMetric, type SnapshotRow } from "./analytics-points.js";
import { EFFECTIVE, postRates, postReadings, segmentOf } from "./post-readings.js";

export const MAX_ANALYTICS_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
/** Bound on posts aggregated by one overview request; a larger selection must use a narrower range or one account. */
export const MAX_OVERVIEW_POSTS = 5000;

/** Earliest instant analytics accepts; older (or pre-epoch) instants are rejected before reaching PostgreSQL. */
export const EARLIEST_ANALYTICS_INSTANT = Date.UTC(2000, 0, 1);
/** ISO 8601 date-time with an explicit Z or offset; other Date-parsable strings are refused. */
export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseAnalyticsInstant(value: string): Date {
  const parsed = new Date(value);
  if (!ISO_INSTANT.test(value) || Number.isNaN(parsed.getTime()) || parsed.getTime() < EARLIEST_ANALYTICS_INSTANT) throw new ContractError("VALIDATION_ERROR");
  return parsed;
}

export function assertAnalyticsRange(from: Date, to: Date): void {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from.getTime() < EARLIEST_ANALYTICS_INSTANT || to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_ANALYTICS_RANGE_MS) {
    throw new ContractError("VALIDATION_ERROR");
  }
}

const HOUR_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every section of one response reads the same database snapshot (must be the first statement). */
export async function consistentRead(client: pg.PoolClient): Promise<void> {
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
}

/** Longest one statement of a screen or a CSV page may run. */
export const READ_TIMEOUT_MS = 20_000;
/** A read-only transaction for screens and files. A selection too big to answer in time is refused in a way the reader can act on. */
export async function boundedRead<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>, timeoutMs = READ_TIMEOUT_MS): Promise<T> {
  try {
    return await withTransaction(pool, async (client) => {
      await consistentRead(client);
      await client.query("SELECT set_config('statement_timeout', $1, true)", [String(timeoutMs)]);
      return work(client);
    });
  } catch (error) {
    if ((error as { code?: string }).code === "57014") throw new ContractError("VALIDATION_ERROR", { reason: "SELECTION_TOO_LARGE" });
    throw error;
  }
}

/** An instant inside a cursor, or a refusal. */
export function cursorInstant(iso: string | undefined): Date {
  const at = new Date(iso ?? "");
  if (!ISO_INSTANT.test(iso ?? "") || Number.isNaN(at.getTime()) || at.getTime() < EARLIEST_ANALYTICS_INSTANT) throw new SchemaError();
  return at;
}

/** Keyset cursors carry their kind so one endpoint's cursor is refused by another. */
export function cursorParts(cursor: string, kind: "posts" | "followers"): { id: string; parts: string[] } {
  const decoded = decodeCursor(cursor);
  const [found, ...parts] = decoded.sort.split("|");
  if (found !== kind || !UUID.test(decoded.id)) throw new SchemaError();
  return { id: decoded.id, parts };
}

export function prefixed(alias: string): string {
  return SNAPSHOT_COLUMNS.split(",").map((column) => column.trim()).filter(Boolean).map((column) => {
    const name = column.replace(/::text$/, "");
    return `${alias}.${column} AS ${alias}_${name}`;
  }).join(", ");
}

export function rowFrom(record: Record<string, unknown>, alias: string): SnapshotRow | null {
  if (record[`${alias}_id`] == null) return null;
  const pick = (name: string) => record[`${alias}_${name}`];
  return {
    id: pick("id") as string,
    post_id: pick("post_id") as string,
    observed_at: pick("observed_at") as Date,
    collected_at: pick("collected_at") as Date,
    ...(Object.fromEntries(POST_COUNTERS.map((name) => [name, pick(name)])) as Record<(typeof POST_COUNTERS)[number], string | null>),
    quality: pick("quality") as string,
    metric_metadata: pick("metric_metadata") as SnapshotRow["metric_metadata"],
    source_kind: pick("source_kind") as string,
    source_version: pick("source_version") as string,
    metric_schema_version: pick("metric_schema_version") as string,
    supersedes_snapshot_id: pick("supersedes_snapshot_id") as string | null,
    trust: pick("trust") as SnapshotRow["trust"],
    withdrawn: pick("withdrawn") as boolean,
  };
}

function segment(row: SnapshotRow): string {
  return segmentOf(row.trust, row.source_version, row.metric_schema_version);
}

export interface Range { min: string | null; max: string | null }
function widen(range: Range, at: Date): void {
  const iso = at.toISOString();
  if (range.min === null || iso < range.min) range.min = iso;
  if (range.max === null || iso > range.max) range.max = iso;
}

function increment(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

export interface LifetimeMetric {
  metric: PostMetric;
  status: "AVAILABLE" | "UNAVAILABLE";
  reason: string | null;
  total: string | null;
  postsWithValue: number;
  postsMissing: number;
  missingReasons: Record<string, number>;
  /** Posts with a value per compatibility segment, so mixed sources are visible. */
  bySegment: Record<string, number>;
  /** Observation times of the values used. */
  observedRange: Range;
  /** Posts whose newest reading of this metric is not exact, so an older exact one is used. */
  postsUsingOlderReading: number;
}

export interface WindowMetric {
  metric: PostMetric;
  status: "AVAILABLE" | "UNAVAILABLE";
  reason: string | null;
  netChange: string | null;
  postsWithChange: number;
  postsDecreased: number;
  /** Posts whose newest reading at either end is not exact, so an older exact one is used there. */
  postsUsingOlderReading: number;
  /** Posts whose start was read so long before the range that their change covers a longer time than the range. */
  postsStartedLongBefore: number;
  excluded: Record<string, number>;
  startObservedRange: Range;
  endObservedRange: Range;
}

const WEEK_MS = 7 * 24 * HOUR_MS;
/** How far before the range a start may lie: one range length, and at most a week. */
export const startAllowanceMs = (from: Date, to: Date): number => Math.min(to.getTime() - from.getTime(), WEEK_MS);

/**
 * Accounts in the scope (one when accountId is given; another scope's account is not found). A listing
 * leaves out accounts created after the knowledge cutoff; display handles are current state.
 */
export async function accountsIn(client: pg.PoolClient, scopeId: string, accountId: string | null, knowledgeCutoffAt: Date | null = null): Promise<Array<{ id: string; platform: string; display_handle: string | null }>> {
  const rows = await client.query<{ id: string; platform: string; display_handle: string | null }>(
    "SELECT id, platform, display_handle FROM scope_accounts WHERE scope_id = $1 AND ($2::uuid IS NULL OR id = $2) AND ($2::uuid IS NOT NULL OR $3::timestamptz IS NULL OR created_at <= $3) ORDER BY created_at, id",
    [scopeId, accountId, knowledgeCutoffAt],
  );
  if (accountId && rows.rowCount !== 1) throw new ContractError("NOT_FOUND");
  return rows.rows;
}

export interface OverviewInput { actorUserId: string; scopeId: string; from: Date; to: Date; knowledgeCutoffAt: Date; accountId?: string | null }
/** Filled with the exact snapshots counted in each total, change and rate, for a report's evidence. */
export interface OverviewEvidence { lifetime: Partial<Record<PostMetric, string[]>>; window: Partial<Record<PostMetric, string[]>>; rate: string[] }
/** One post's part of a growth figure: the readings its change is taken between. */
export interface GrowthPart { postId: string; platform: string; start: { value: string; observedAt: Date }; end: { value: string; observedAt: Date; snapshotId: string } }
/** What the parts of one screen share, so its chart and its headline rest on the same posts and readings. */
export interface OverviewParts { observed: Array<{ postId: string; platform: string; /** The newest reading, exact or not. */ latest: SnapshotRow }>; window: Partial<Record<PostMetric, GrowthPart[]>> }

type Selection = Omit<OverviewInput, "actorUserId">;

/**
 * Lifetime totals of posts published in [from, to] (METRICS.md section 10). Each post counts once per metric, at its
 * latest exact effective value at or before `to` learned by the cutoff. The caller has authorized the scope.
 */
export async function lifetimeTotals(client: pg.PoolClient, input: Selection, platforms: string[], evidence?: OverviewEvidence) {
  const found = await client.query<Record<string, unknown>>(
    `WITH selected AS (
       SELECT posts.id, accounts.platform
       FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id
       WHERE posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' AND posts.published_at >= $2 AND posts.published_at <= $3
         AND posts.discovered_at <= $4 AND ($5::uuid IS NULL OR posts.account_id = $5)
       ORDER BY posts.published_at, posts.id
       LIMIT ${MAX_OVERVIEW_POSTS + 1}
     )
     SELECT selected.id AS post_id, selected.platform, ${prefixed("latest")}
     FROM selected
     LEFT JOIN LATERAL (
       SELECT * FROM post_snapshots s WHERE s.post_id = selected.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$4")}
       ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1
     ) latest ON true`,
    [input.scopeId, input.from, input.to, input.knowledgeCutoffAt, input.accountId ?? null],
  );
  if (found.rows.length > MAX_OVERVIEW_POSTS) throw new ContractError("VALIDATION_ERROR");
  const posts = found.rows.map((record) => ({ postId: record.post_id as string, platform: record.platform as string, latest: rowFrom(record, "latest") }));
  const boundary = { scopeId: input.scopeId, asOf: input.to, knowledgeCutoffAt: input.knowledgeCutoffAt };
  // Only posts whose newest reading is not exact need a second look, which is rare for collected data.
  const older = new Map<PostMetric, Awaited<ReturnType<typeof postReadings>>>();
  for (const metric of POST_METRICS) older.set(metric, await postReadings(client, { ...boundary, metric, posts: posts.filter((post) => post.latest && summableMetrics(post.platform).includes(metric) && exactMetric(post.latest, metric, post.platform) === null && metricReason(post.latest, metric, post.platform) !== "DEFINITION_UNAVAILABLE") }));
  const complete = (row: SnapshotRow, platform: string) => exactMetric(row, "core_engagements", platform) !== null && exactMetric(row, "impressions", platform) !== null;
  const olderRates = await postRates(client, { ...boundary, posts: posts.filter((post) => post.latest && !complete(post.latest, post.platform) && metricReason(post.latest, "core_engagements", post.platform) !== "DEFINITION_UNAVAILABLE") });

  return platforms.map((platform) => {
    const rows = posts.filter((post) => post.platform === platform);
    const metrics = summableMetrics(platform).map((metric): LifetimeMetric => {
      const result: LifetimeMetric = { metric, status: "UNAVAILABLE", reason: rows.length === 0 ? "NO_POSTS_IN_SELECTION" : "NO_POST_HAS_AN_EXACT_VALUE", total: null, postsWithValue: 0, postsMissing: 0, missingReasons: {}, bySegment: {}, observedRange: { min: null, max: null }, postsUsingOlderReading: 0 };
      let total = 0n;
      for (const { postId, latest } of rows) {
        const newest = latest ? exactMetric(latest, metric, platform) : null;
        const earlier = newest === null ? older.get(metric)!.get(postId)?.last : undefined;
        const used = latest && newest !== null ? { snapshotId: latest.id, observedAt: latest.observed_at, value: newest, segment: segment(latest) } : earlier;
        if (!used) {
          result.postsMissing += 1;
          increment(result.missingReasons, latest ? metricReason(latest, metric, platform) : "NO_OBSERVATION");
          continue;
        }
        total += BigInt(used.value);
        if (evidence) (evidence.lifetime[metric] ??= []).push(used.snapshotId);
        result.postsWithValue += 1;
        if (earlier) result.postsUsingOlderReading += 1;
        increment(result.bySegment, used.segment);
        widen(result.observedRange, used.observedAt);
      }
      if (result.postsWithValue > 0) {
        result.status = "AVAILABLE";
        result.reason = null;
        result.total = total.toString();
      }
      return result;
    }).filter((item) => item.total !== null || !isOptionalMetric(item.metric));
    // Weighted engagement rate: ratio of sums, each post at its latest observation with every component exact.
    let numerator = 0n;
    let denominator = 0n;
    let included = 0;
    let usingOlder = 0;
    const observedRange: Range = { min: null, max: null };
    const excluded: Record<string, number> = {};
    for (const { postId, latest } of rows) {
      if (!latest) { increment(excluded, "NO_OBSERVATION"); continue; }
      const earlier = olderRates.get(postId);
      const used = complete(latest, platform)
        ? { snapshotId: latest.id, observedAt: latest.observed_at, numerator: exactMetric(latest, "core_engagements", platform)!, denominator: exactMetric(latest, "impressions", platform)! } : earlier;
      if (!used) {
        increment(excluded, exactMetric(latest, "core_engagements", platform) === null ? metricReason(latest, "core_engagements", platform) : `DENOMINATOR_${metricReason(latest, "impressions", platform)}`);
        continue;
      }
      if (BigInt(used.denominator) === 0n) { increment(excluded, "ZERO_DENOMINATOR"); continue; }
      numerator += BigInt(used.numerator);
      denominator += BigInt(used.denominator);
      included += 1;
      if (earlier) usingOlder += 1;
      widen(observedRange, used.observedAt);
      evidence?.rate.push(used.snapshotId);
    }
    const rate = denominator > 0n ? Number(numerator) / Number(denominator) : null;
    return {
      platform,
      posts: rows.length,
      metrics,
      weightedEngagementRate: {
        status: rate === null ? "UNAVAILABLE" : "AVAILABLE",
        reason: rate !== null ? null : rows.length === 0 ? "NO_POSTS_IN_SELECTION" : "NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS",
        denominator: "impressions",
        numerator: included > 0 ? numerator.toString() : null,
        denominatorValue: included > 0 ? denominator.toString() : null,
        rate: rate === null ? null : roundFact(rate),
        percent: rate === null ? null : roundFact(100 * rate),
        postsIncluded: included,
        postsExcluded: rows.length - included,
        postsUsingOlderReading: usingOlder,
        observedRange,
        excluded,
      },
    };
  });
}

/**
 * Totals, change and followers inside a caller's transaction; reports use this part alone. The caller has authorized
 * the scope. Window change covers posts observed in (from, to]: each metric's latest exact value in the window minus its
 * latest exact value at or before `from`.
 */
export async function overviewWithin(client: pg.PoolClient, input: Selection, evidence?: OverviewEvidence, parts?: OverviewParts) {
  assertAnalyticsRange(input.from, input.to);
  const asOf = input.to;
  const accounts = await accountsIn(client, input.scopeId, input.accountId ?? null, input.knowledgeCutoffAt);
  const platforms = [...new Set(accounts.map((item) => item.platform))].sort();
  const lifetime = await lifetimeTotals(client, input, platforms, evidence);
  const windowRows = await client.query<Record<string, unknown>>(
    `WITH observed AS (
       SELECT DISTINCT s.post_id FROM post_snapshots s
       WHERE s.scope_id = $1 AND s.observed_at > $2 AND s.observed_at <= $3 AND s.collected_at <= $4
     ), selected AS (
       SELECT posts.id, accounts.platform, posts.published_at
       FROM observed JOIN posts ON posts.id = observed.post_id AND posts.scope_id = $1
       JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id
       WHERE posts.deletion_state = 'ACTIVE' AND posts.discovered_at <= $4 AND ($5::uuid IS NULL OR posts.account_id = $5)
       ORDER BY posts.id
       LIMIT ${MAX_OVERVIEW_POSTS + 1}
     )
     SELECT selected.id AS post_id, selected.platform, selected.published_at, ${prefixed("startobs")}, ${prefixed("endobs")}
     FROM selected
     LEFT JOIN LATERAL (
       SELECT * FROM post_snapshots s WHERE s.post_id = selected.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$2", "$4")}
       ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1
     ) startobs ON true
     LEFT JOIN LATERAL (
       SELECT * FROM post_snapshots s WHERE s.post_id = selected.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$4")}
       ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1
     ) endobs ON true
     -- A post whose readings in the window were all withdrawn or corrected away was not read in the window.
     WHERE endobs.observed_at > $2`,
    [input.scopeId, input.from, asOf, input.knowledgeCutoffAt, input.accountId ?? null],
  );
  if (windowRows.rows.length > MAX_OVERVIEW_POSTS) throw new ContractError("VALIDATION_ERROR");

  const observed = windowRows.rows.map((row) => ({ postId: row.post_id as string, platform: row.platform as string, publishedAt: row.published_at as Date | null, start: rowFrom(row, "startobs"), latest: rowFrom(row, "endobs")! }));
  if (parts) parts.observed = observed;
  // Where the newest reading at an end is not exact, the exact one before it is used. That needs a second look only there.
  const sides = { start: new Map<PostMetric, Awaited<ReturnType<typeof postReadings>>>(), end: new Map<PostMetric, Awaited<ReturnType<typeof postReadings>>>() };
  for (const metric of POST_METRICS) for (const side of ["start", "end"] as const) sides[side].set(metric, await postReadings(client, {
    scopeId: input.scopeId, metric, asOf: side === "start" ? input.from : asOf, knowledgeCutoffAt: input.knowledgeCutoffAt,
    posts: observed.filter((post) => { const newest = side === "start" ? post.start : post.latest; return newest && summableMetrics(post.platform).includes(metric) && exactMetric(newest, metric, post.platform) === null && metricReason(newest, metric, post.platform) !== "DEFINITION_UNAVAILABLE"; }),
  }));
  const allowedStart = input.from.getTime() - startAllowanceMs(input.from, asOf);
  const windowChange = platforms.map((platform) => {
    const rows = observed.filter((post) => post.platform === platform);
    const metrics = summableMetrics(platform).map((metric): WindowMetric => {
      const result: WindowMetric = { metric, status: "UNAVAILABLE", reason: rows.length === 0 ? "NO_POSTS_OBSERVED_IN_WINDOW" : "NO_POST_HAS_A_COMPARABLE_START_AND_END", netChange: null, postsWithChange: 0, postsDecreased: 0, postsUsingOlderReading: 0, postsStartedLongBefore: 0, excluded: {}, startObservedRange: { min: null, max: null }, endObservedRange: { min: null, max: null } };
      let total = 0n;
      const exactOf = (row: SnapshotRow, side: "start" | "end") => {
        const value = exactMetric(row, metric, platform);
        return value !== null ? { snapshotId: row.id, observedAt: row.observed_at, value, segment: segment(row) } : sides[side].get(metric)!.get(row.post_id)?.last;
      };
      for (const { postId, publishedAt, start: startRow, latest } of rows) {
        const end = exactOf(latest, "end");
        // An exact value from before the range says nothing about the range.
        if (!end || end.observedAt.getTime() <= input.from.getTime()) { increment(result.excluded, `END_${metricReason(latest, metric, platform)}`); continue; }
        if (!startRow) { increment(result.excluded, publishedAt && publishedAt.getTime() > input.from.getTime() ? "PUBLISHED_IN_WINDOW_NO_START" : "NO_START_OBSERVATION"); continue; }
        const start = exactOf(startRow, "start");
        if (!start) { increment(result.excluded, `START_${metricReason(startRow, metric, platform)}`); continue; }
        if (start.segment !== end.segment) { increment(result.excluded, "INCOMPATIBLE_SOURCE"); continue; }
        const change = BigInt(end.value) - BigInt(start.value);
        if (change < 0n) result.postsDecreased += 1;
        if (start.snapshotId !== startRow.id || end.snapshotId !== latest.id) result.postsUsingOlderReading += 1;
        if (start.observedAt.getTime() < allowedStart) result.postsStartedLongBefore += 1;
        total += change;
        if (evidence) (evidence.window[metric] ??= []).push(start.snapshotId, end.snapshotId);
        if (parts) (parts.window[metric] ??= []).push({ postId, platform, start: { value: start.value, observedAt: start.observedAt }, end: { value: end.value, observedAt: end.observedAt, snapshotId: end.snapshotId } });
        result.postsWithChange += 1;
        widen(result.startObservedRange, start.observedAt);
        widen(result.endObservedRange, end.observedAt);
      }
      if (result.postsWithChange > 0) {
        result.status = "AVAILABLE";
        result.reason = null;
        result.netChange = total.toString();
      }
      return result;
    }).filter((item) => item.netChange !== null || !isOptionalMetric(item.metric));
    return { platform, posts: rows.length, metrics };
  });

  const audience = [];
  for (const item of accounts) audience.push({ accountId: item.id, displayHandle: item.display_handle, platform: item.platform, ...(await followerWindow(client, input.scopeId, item.id, input.from, asOf, input.knowledgeCutoffAt)) });

  return {
    schemaVersion: ANALYTICS_SCHEMA,
    algorithmVersion: ANALYTICS_ALGORITHM,
    scopeId: input.scopeId,
    accountId: input.accountId ?? null,
    window: { from: input.from.toISOString(), to: asOf.toISOString() },
    asOf: asOf.toISOString(),
    knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
    selection: {
      accounts: accounts.map((item) => ({ accountId: item.id, platform: item.platform, displayHandle: item.display_handle })),
      lifetime: "posts published in the window, each metric at its latest exact value at or before the window end",
      windowChange: "posts observed in the window; change from each metric's latest exact value at or before the window start",
    },
    lifetime,
    windowChange,
    audience,
    formula: ANALYTICS_FORMULAS,
    score: null,
    projection: null,
  };
}

interface FollowerRow { id: string; observed_at: Date; collected_at: Date; followers: string | null; quality: string; availability: string | null; display: string | null; trust: string; source_kind: string; source_version: string; metric_schema_version: string }

/** Follower counts that still count at the knowledge cutoff ($5): not corrected and not withdrawn. */
const FOLLOWERS_IN_EFFECT = "NOT withdrawn AND NOT EXISTS (SELECT 1 FROM account_snapshots later WHERE later.supersedes_snapshot_id = account_snapshots.id AND later.collected_at <= $5)";

const FOLLOWER_COLUMNS = `id, observed_at, collected_at, followers::text, COALESCE(metric_metadata -> 'followers' ->> 'quality', quality::text) AS quality,
  COALESCE(metric_metadata -> 'followers' ->> 'availability', CASE WHEN followers IS NULL THEN 'NOT_RETURNED' ELSE 'PRESENT' END) AS availability,
  metric_metadata -> 'followers' ->> 'display' AS display, trust::text, source_kind::text, source_version, metric_schema_version`;

/**
 * Observational follower change (METRICS.md section 9): the last exact observation in the window and the
 * first exact observation from the same source segment (the cohort rule) in the window. Same-instant
 * duplicates count once. The source is the latest observation's; another source's pair is not used.
 */
export async function followerWindow(client: pg.PoolClient, scopeId: string, accountId: string, from: Date, to: Date, knowledgeCutoffAt: Date) {
  const last = await client.query<FollowerRow>(
    `SELECT ${FOLLOWER_COLUMNS} FROM account_snapshots
     WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at <= $4 AND collected_at <= $5 AND ${FOLLOWERS_IN_EFFECT}
       AND followers IS NOT NULL AND COALESCE(metric_metadata -> 'followers' ->> 'quality', quality::text) = 'EXACT'
     ORDER BY observed_at DESC, collected_at DESC, id DESC LIMIT 1`,
    [accountId, scopeId, from, to, knowledgeCutoffAt],
  );
  const counts = await client.query<{ exact_instants: number; observations: number }>(
    `SELECT count(DISTINCT observed_at) FILTER (WHERE followers IS NOT NULL AND COALESCE(metric_metadata -> 'followers' ->> 'quality', quality::text) = 'EXACT')::int AS exact_instants,
            count(*)::int AS observations
     FROM account_snapshots WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at <= $4 AND collected_at <= $5 AND ${FOLLOWERS_IN_EFFECT}`,
    [accountId, scopeId, from, to, knowledgeCutoffAt],
  );
  const coverage = { observations: counts.rows[0]?.observations ?? 0, exactInstants: counts.rows[0]?.exact_instants ?? 0 };
  const end = last.rows[0];
  const base = { conversion: null, conversionReason: "ACCOUNT_LEVEL_DELTA_DOES_NOT_ATTRIBUTE_FOLLOWS_TO_POSTS", coverage };
  const empty = { start: null, end: null, net: null, elapsedHours: null, velocityPerHour: null, growthPercent: null, growthPercentReason: null };
  if (!end) return { ...base, ...empty, status: "UNAVAILABLE", reason: coverage.observations > 0 ? "NO_EXACT_OBSERVATION" : "NO_OBSERVATION" };
  const first = await client.query<FollowerRow>(
    `SELECT ${FOLLOWER_COLUMNS} FROM account_snapshots
     WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at < $4 AND collected_at <= $5 AND ${FOLLOWERS_IN_EFFECT}
       AND followers IS NOT NULL AND COALESCE(metric_metadata -> 'followers' ->> 'quality', quality::text) = 'EXACT'
       AND trust::text = $6 AND metric_schema_version = $8 AND ($6 = 'SELF_REPORTED' OR source_version = $7)
     ORDER BY observed_at, collected_at DESC, id DESC LIMIT 1`,
    [accountId, scopeId, from, end.observed_at, knowledgeCutoffAt, end.trust, end.source_version, end.metric_schema_version],
  );
  const start = first.rows[0];
  const point = (row: FollowerRow) => ({ snapshotId: row.id, observedAt: row.observed_at.toISOString(), value: row.followers, source: { trust: row.trust, sourceKind: row.source_kind, sourceVersion: `${row.source_version}:${row.metric_schema_version}` } });
  if (!start) return { ...base, ...empty, end: point(end), status: "UNAVAILABLE", reason: "FEWER_THAN_TWO_COMPATIBLE_INSTANTS" };
  const net = BigInt(end.followers!) - BigInt(start.followers!);
  const elapsedHours = (end.observed_at.getTime() - start.observed_at.getTime()) / HOUR_MS;
  const startValue = BigInt(start.followers!);
  return {
    ...base,
    status: "AVAILABLE",
    reason: null,
    start: point(start),
    end: point(end),
    net: net.toString(),
    elapsedHours: roundFact(elapsedHours),
    velocityPerHour: roundFact(Number(net) / elapsedHours),
    growthPercent: startValue > 0n ? roundFact(100 * Number(net) / Number(startValue)) : null,
    growthPercentReason: startValue > 0n ? null : "START_NOT_POSITIVE",
  };
}

/** Follower change for one account plus a keyset page of its stored follower observations (missing values listed, never zero). */
export async function audienceChange(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; from: Date; to: Date; knowledgeCutoffAt: Date; limit?: number; cursor?: string },
) {
  assertAnalyticsRange(input.from, input.to);
  let page: { limit: number; cursor?: string };
  let after: { observedAt: Date; collectedAt: Date; id: string } | null = null;
  try {
    page = parsePageRequest({ ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
    if (page.cursor) {
      const { id, parts } = cursorParts(page.cursor, "followers");
      if (parts.length !== 2) throw new SchemaError();
      after = { observedAt: cursorInstant(parts[0]), collectedAt: cursorInstant(parts[1]), id };
    }
  } catch {
    throw new ContractError("VALIDATION_ERROR");
  }
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const accounts = await accountsIn(client, input.scopeId, input.accountId);
    const change = await followerWindow(client, input.scopeId, input.accountId, input.from, input.to, input.knowledgeCutoffAt);
    const rows = await client.query<FollowerRow>(
      `SELECT ${FOLLOWER_COLUMNS} FROM account_snapshots
       WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at <= $4 AND collected_at <= $5 AND ${FOLLOWERS_IN_EFFECT}
         AND ($6::timestamptz IS NULL OR (observed_at, collected_at, id) > ($6::timestamptz, $7::timestamptz, $8::uuid))
       ORDER BY observed_at, collected_at, id LIMIT $9`,
      [input.accountId, input.scopeId, input.from, input.to, input.knowledgeCutoffAt, after?.observedAt ?? null, after?.collectedAt ?? null, after?.id ?? null, page.limit + 1],
    );
    const items = rows.rows.slice(0, page.limit);
    const lastItem = items.at(-1);
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      accountId: input.accountId,
      platform: accounts[0]!.platform,
      metric: "followers",
      window: { from: input.from.toISOString(), to: input.to.toISOString() },
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      ...change,
      observations: {
        items: items.map((row, index) => ({
          snapshotId: row.id,
          gapBefore: isCollectionGap(items[index - 1]?.observed_at ?? after?.observedAt ?? null, row.observed_at, row.source_kind === "OFFICIAL_API" ? DEFAULT_POLLING_POLICY.accountMetricsEveryMs : null),
          observedAt: row.observed_at.toISOString(),
          value: row.quality === "EXACT" ? row.followers : null,
          availability: row.availability,
          quality: row.quality,
          display: row.display,
          source: { trust: row.trust, sourceKind: row.source_kind, sourceVersion: `${row.source_version}:${row.metric_schema_version}` },
        })),
        nextCursor: rows.rows.length > page.limit && lastItem ? encodeCursor({ version: 1, id: lastItem.id, sort: `followers|${lastItem.observed_at.toISOString()}|${lastItem.collected_at.toISOString()}` }) : null,
      },
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
}

/** Newest effective observations returned for one post; the total is given when more are stored. */
export const MAX_POST_OBSERVATIONS = 500;

/**
 * METRICS.md section 11: more than twice the target cadence between two collected observations is a collection gap.
 * Hand-entered observations have no cadence, so nothing is said about them.
 */
function isCollectionGap(previous: Date | null, at: Date, cadenceMs: number | null): boolean {
  return previous !== null && cadenceMs !== null && at.getTime() - previous.getTime() > 2 * cadenceMs;
}

/** Provider display text of an approximate counter (for example 1.2K), kept apart from exact values. */
export function displayOf(row: SnapshotRow | null, metric: PostMetric): string | null {
  return row && metric !== "core_engagements" ? row.metric_metadata[metric]?.display ?? null : null;
}

/**
 * Every effective observation of one post at a replay boundary, oldest first, with each metric's exact value or
 * reason. A corrected observation keeps the values it replaced, so a chart can say what changed and when.
 */
export async function listPostObservations(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
) {
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const post = await scopedPost(client, input.scopeId, input.postId);
    const identity = await client.query<{ external_post_id: string | null; manual_dedup_key: string | null }>("SELECT external_post_id, manual_dedup_key FROM posts WHERE id = $1 AND scope_id = $2", [input.postId, input.scopeId]);
    const rows = await client.query<SnapshotRow & { total: number }>(
      `SELECT ${SNAPSHOT_COLUMNS}, count(*) OVER ()::int AS total FROM post_snapshots s
       WHERE s.post_id = $1 AND s.scope_id = $2 AND ${EFFECTIVE("s", "$3", "$4")}
       ORDER BY observed_at DESC, collected_at DESC, id DESC LIMIT ${MAX_POST_OBSERVATIONS}`,
      [input.postId, input.scopeId, input.asOf, input.knowledgeCutoffAt],
    );
    const replacedIds = rows.rows.map((row) => row.supersedes_snapshot_id).filter((id): id is string => id !== null);
    const replaced = replacedIds.length === 0 ? [] : (await client.query<SnapshotRow>(`SELECT ${SNAPSHOT_COLUMNS} FROM post_snapshots WHERE id = ANY($1::uuid[]) AND post_id = $2 AND scope_id = $3`, [replacedIds, input.postId, input.scopeId])).rows;
    const metricsOf = (row: SnapshotRow) => Object.fromEntries(POST_METRICS.map((metric) => {
      const value = exactMetric(row, metric, post.platform);
      return [metric, { value, reason: value === null ? metricReason(row, metric, post.platform) : null, display: displayOf(row, metric) }];
    })) as Record<PostMetric, { value: string | null; reason: string | null; display: string | null }>;
    const total = rows.rows[0]?.total ?? 0;
    let collectedBefore: Date | null = null;
    return {
      scopeId: input.scopeId,
      postId: input.postId,
      post: { accountId: post.accountId, platform: post.platform, publishedAt: post.publishedAt?.toISOString() ?? null, externalPostId: identity.rows[0]!.external_post_id, manualKey: identity.rows[0]!.manual_dedup_key },
      asOf: input.asOf.toISOString(),
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      counters: COUNTER_COLUMNS,
      total,
      omittedOlder: total - rows.rows.length,
      items: rows.rows.reverse().map((row) => {
        const cadence = row.source_kind === "OFFICIAL_API" ? postCadenceMs(DEFAULT_POLLING_POLICY, { publishedAt: post.publishedAt, now: row.observed_at }) ?? DEFAULT_POLLING_POLICY.oldPostEveryMs : null;
        const gapBefore = isCollectionGap(collectedBefore, row.observed_at, cadence);
        if (row.source_kind === "OFFICIAL_API") collectedBefore = row.observed_at;
        const original = replaced.find((item) => item.id === row.supersedes_snapshot_id);
        return {
          snapshotId: row.id,
          observedAt: row.observed_at.toISOString(),
          collectedAt: row.collected_at.toISOString(),
          segment: segment(row),
          gapBefore,
          source: { trust: row.trust, sourceKind: row.source_kind, sourceVersion: `${row.source_version}:${row.metric_schema_version}` },
          metrics: metricsOf(row),
          correction: original ? { replacedSnapshotId: original.id, correctedAt: row.collected_at.toISOString(), replaced: metricsOf(original) } : null,
        };
      }),
    };
  });
}
