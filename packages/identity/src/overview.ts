import type pg from "pg";
import { ContractError, POST_COUNTERS, decodeCursor, encodeCursor, isOptionalMetric, parsePageRequest, SchemaError, summableMetrics } from "@ca/contracts";
import { ANALYTICS_ALGORITHM, ANALYTICS_FORMULAS, ANALYTICS_SCHEMA, DEFAULT_POLLING_POLICY, postCadenceMs, roundFact } from "@ca/domain";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";
import { COUNTER_COLUMNS, POST_METRICS, SNAPSHOT_COLUMNS, exactMetric, metricReason, scopedPost, type PostMetric, type SnapshotRow } from "./analytics-points.js";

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

/** Keyset cursors carry their kind so one endpoint's cursor is refused by another. */
function decodeKeyset(cursor: string, kind: "posts" | "followers"): { at: Date; id: string } {
  const decoded = decodeCursor(cursor);
  if (!decoded.sort.startsWith(`${kind}|`) || !UUID.test(decoded.id)) throw new SchemaError();
  const iso = decoded.sort.slice(kind.length + 1);
  const at = new Date(iso);
  if (!ISO_INSTANT.test(iso) || Number.isNaN(at.getTime()) || at.getTime() < EARLIEST_ANALYTICS_INSTANT) throw new SchemaError();
  return { at, id: decoded.id };
}

function encodeKeyset(kind: "posts" | "followers", at: string, id: string): string {
  return encodeCursor({ version: 1, id, sort: `${kind}|${at}` });
}

/** The effective (not superseded at this boundary) snapshot of a post, latest first. */
const EFFECTIVE = (alias: string, observedBound: string, cutoff: string) => `
  ${alias}.observed_at <= ${observedBound} AND ${alias}.collected_at <= ${cutoff}
  AND NOT ${alias}.withdrawn AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = ${alias}.id AND correction.observed_at <= ${observedBound} AND correction.collected_at <= ${cutoff})`;

function prefixed(alias: string): string {
  return SNAPSHOT_COLUMNS.split(",").map((column) => column.trim()).filter(Boolean).map((column) => {
    const name = column.replace(/::text$/, "");
    return `${alias}.${column} AS ${alias}_${name}`;
  }).join(", ");
}

function rowFrom(record: Record<string, unknown>, alias: string): SnapshotRow | null {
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

/** cohort-v1 compatibility rule (domain sourceSegment): official by source and schema version; self-reported sources share a segment per schema. */
function segmentOf(trust: string, sourceVersion: string, schemaVersion: string): string {
  return trust === "SELF_REPORTED" ? `SELF_REPORTED|self-reported:${schemaVersion}` : `${trust}|${sourceVersion}:${schemaVersion}`;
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
  observedRange: Range;
}

export interface WindowMetric {
  metric: PostMetric;
  status: "AVAILABLE" | "UNAVAILABLE";
  reason: string | null;
  netChange: string | null;
  postsWithChange: number;
  postsDecreased: number;
  excluded: Record<string, number>;
  startObservedRange: Range;
  endObservedRange: Range;
}

/**
 * Accounts in the scope (one when accountId is given; another scope's account is not found). A listing
 * leaves out accounts created after the knowledge cutoff; display handles are current state.
 */
async function accountsIn(client: pg.PoolClient, scopeId: string, accountId: string | null, knowledgeCutoffAt: Date | null = null): Promise<Array<{ id: string; platform: string; display_handle: string | null }>> {
  const rows = await client.query<{ id: string; platform: string; display_handle: string | null }>(
    "SELECT id, platform, display_handle FROM scope_accounts WHERE scope_id = $1 AND ($2::uuid IS NULL OR id = $2) AND ($2::uuid IS NOT NULL OR $3::timestamptz IS NULL OR created_at <= $3) ORDER BY created_at, id",
    [scopeId, accountId, knowledgeCutoffAt],
  );
  if (accountId && rows.rowCount !== 1) throw new ContractError("NOT_FOUND");
  return rows.rows;
}

interface OverviewInput { actorUserId: string; scopeId: string; from: Date; to: Date; knowledgeCutoffAt: Date; accountId?: string | null }
/** Filled with the exact snapshots counted in each total, change and rate, for a report's evidence. */
export interface OverviewEvidence { lifetime: Partial<Record<PostMetric, string[]>>; window: Partial<Record<PostMetric, string[]>>; rate: string[] }

/**
 * Scoped overview (METRICS.md section 10). Lifetime totals cover posts published in [from, to]; each
 * post counts once, at its latest effective observation at or before `to` learned by the cutoff.
 * Window change covers posts observed in (from, to] and needs a start observation at or before `from`.
 */
export async function scopeOverview(pool: pg.Pool, input: OverviewInput) {
  assertAnalyticsRange(input.from, input.to);
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    return overviewWithin(client, input);
  });
}

/** The same overview inside a caller's transaction. The caller has authorized the scope. */
export async function overviewWithin(client: pg.PoolClient, input: Omit<OverviewInput, "actorUserId">, evidence?: OverviewEvidence) {
  assertAnalyticsRange(input.from, input.to);
  const asOf = input.to;
  const accounts = await accountsIn(client, input.scopeId, input.accountId ?? null, input.knowledgeCutoffAt);
  const lifetimeRows = await client.query<Record<string, unknown>>(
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
    [input.scopeId, input.from, asOf, input.knowledgeCutoffAt, input.accountId ?? null],
  );
  if (lifetimeRows.rows.length > MAX_OVERVIEW_POSTS) throw new ContractError("VALIDATION_ERROR");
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
     ) endobs ON true`,
    [input.scopeId, input.from, asOf, input.knowledgeCutoffAt, input.accountId ?? null],
  );
  if (windowRows.rows.length > MAX_OVERVIEW_POSTS) throw new ContractError("VALIDATION_ERROR");

  const platforms = [...new Set(accounts.map((item) => item.platform))].sort();
  const lifetime = platforms.map((platform) => {
    const rows = lifetimeRows.rows.filter((row) => row.platform === platform);
    const metrics = summableMetrics(platform).map((metric): LifetimeMetric => {
      const result: LifetimeMetric = { metric, status: "UNAVAILABLE", reason: rows.length === 0 ? "NO_POSTS_IN_SELECTION" : "NO_POST_HAS_AN_EXACT_VALUE", total: null, postsWithValue: 0, postsMissing: 0, missingReasons: {}, bySegment: {}, observedRange: { min: null, max: null } };
      let total = 0n;
      for (const record of rows) {
        const latest = rowFrom(record, "latest");
        const value = latest ? exactMetric(latest, metric, platform) : null;
        if (!latest || value === null) {
          result.postsMissing += 1;
          increment(result.missingReasons, latest ? metricReason(latest, metric, platform) : "NO_OBSERVATION");
          continue;
        }
        total += BigInt(value);
        if (evidence) (evidence.lifetime[metric] ??= []).push(latest.id);
        result.postsWithValue += 1;
        increment(result.bySegment, segment(latest));
        widen(result.observedRange, latest.observed_at);
      }
      if (result.postsWithValue > 0) {
        result.status = "AVAILABLE";
        result.reason = null;
        result.total = total.toString();
      }
      return result;
    }).filter((item) => item.total !== null || !isOptionalMetric(item.metric));
    // Weighted engagement rate: ratio of sums over posts whose latest observation has every component exact.
    let numerator = 0n;
    let denominator = 0n;
    let included = 0;
    const excluded: Record<string, number> = {};
    for (const record of rows) {
      const latest = rowFrom(record, "latest");
      if (!latest) { increment(excluded, "NO_OBSERVATION"); continue; }
      const core = exactMetric(latest, "core_engagements", platform);
      const impressions = exactMetric(latest, "impressions", platform);
      if (core === null) { increment(excluded, metricReason(latest, "core_engagements", platform)); continue; }
      if (impressions === null) { increment(excluded, `DENOMINATOR_${metricReason(latest, "impressions", platform)}`); continue; }
      if (BigInt(impressions) === 0n) { increment(excluded, "ZERO_DENOMINATOR"); continue; }
      numerator += BigInt(core);
      denominator += BigInt(impressions);
      included += 1;
      evidence?.rate.push(latest.id);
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
        excluded,
      },
    };
  });

  const windowChange = platforms.map((platform) => {
    const rows = windowRows.rows.filter((row) => row.platform === platform);
    const metrics = summableMetrics(platform).map((metric): WindowMetric => {
      const result: WindowMetric = { metric, status: "UNAVAILABLE", reason: rows.length === 0 ? "NO_POSTS_OBSERVED_IN_WINDOW" : "NO_POST_HAS_A_COMPARABLE_START_AND_END", netChange: null, postsWithChange: 0, postsDecreased: 0, excluded: {}, startObservedRange: { min: null, max: null }, endObservedRange: { min: null, max: null } };
      let total = 0n;
      for (const record of rows) {
        const start = rowFrom(record, "startobs");
        const end = rowFrom(record, "endobs")!;
        const endValue = exactMetric(end, metric, platform);
        if (endValue === null) { increment(result.excluded, `END_${metricReason(end, metric, platform)}`); continue; }
        const published = record.published_at as Date | null;
        if (!start) { increment(result.excluded, published && published.getTime() > input.from.getTime() ? "PUBLISHED_IN_WINDOW_NO_START" : "NO_START_OBSERVATION"); continue; }
        const startValue = exactMetric(start, metric, platform);
        if (startValue === null) { increment(result.excluded, `START_${metricReason(start, metric, platform)}`); continue; }
        if (segment(start) !== segment(end)) { increment(result.excluded, "INCOMPATIBLE_SOURCE"); continue; }
        const change = BigInt(endValue) - BigInt(startValue);
        if (change < 0n) result.postsDecreased += 1;
        total += change;
        if (evidence) (evidence.window[metric] ??= []).push(start.id, end.id);
        result.postsWithChange += 1;
        widen(result.startObservedRange, start.observed_at);
        widen(result.endObservedRange, end.observed_at);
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
      lifetime: "posts published in the window, each at its latest observation at or before the window end",
      windowChange: "posts observed in the window; change from the latest observation at or before the window start",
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
 * first exact observation from the same source segment (cohort-v1 rule) in the window. Same-instant
 * duplicates count once. The source is the latest observation's; another source's pair is not used.
 */
async function followerWindow(client: pg.PoolClient, scopeId: string, accountId: string, from: Date, to: Date, knowledgeCutoffAt: Date) {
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
     ORDER BY observed_at, collected_at DESC, id LIMIT 1`,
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
  let after: { observedAt: Date; id: string } | null = null;
  try {
    page = parsePageRequest({ ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
    if (page.cursor) {
      const decoded = decodeKeyset(page.cursor, "followers");
      after = { observedAt: decoded.at, id: decoded.id };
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
         AND ($6::timestamptz IS NULL OR (observed_at, id) > ($6::timestamptz, $7::uuid))
       ORDER BY observed_at, id LIMIT $8`,
      [input.accountId, input.scopeId, input.from, input.to, input.knowledgeCutoffAt, after?.observedAt ?? null, after?.id ?? null, page.limit + 1],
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
        nextCursor: rows.rows.length > page.limit && lastItem ? encodeKeyset("followers", lastItem.observed_at.toISOString(), lastItem.id) : null,
      },
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
}

/** Posts without a publication time returned beside a page (the total is always given). */
export const MAX_UNDATED_POSTS = 20;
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
function displayOf(row: SnapshotRow | null, metric: PostMetric): string | null {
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

/**
 * Keyset page of posts published in [from, to] (newest first) with each post's latest effective observation
 * at or before `to`, learned by the cutoff. Values are exact decimal strings or null with a reason. A client
 * paging through results sends the same from/to/knowledgeCutoffAt with each cursor (the response echoes them).
 */
export async function listPostFacts(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; from: Date; to: Date; knowledgeCutoffAt: Date; accountId?: string | null; limit?: number; cursor?: string },
) {
  assertAnalyticsRange(input.from, input.to);
  let limit: number;
  let after: { publishedAt: Date; id: string } | null = null;
  try {
    const page = parsePageRequest({ ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
    limit = page.limit;
    if (page.cursor) {
      const decoded = decodeKeyset(page.cursor, "posts");
      after = { publishedAt: decoded.at, id: decoded.id };
    }
  } catch {
    throw new ContractError("VALIDATION_ERROR");
  }
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    await accountsIn(client, input.scopeId, input.accountId ?? null);
    const rows = await client.query<Record<string, unknown>>(
      `WITH page AS (
         SELECT posts.id, posts.account_id, posts.published_at, posts.external_post_id, posts.manual_dedup_key, accounts.platform
         FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id
         WHERE posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' AND posts.published_at >= $2 AND posts.published_at <= $3
           AND posts.discovered_at <= $4 AND ($5::uuid IS NULL OR posts.account_id = $5)
           AND ($6::timestamptz IS NULL OR (posts.published_at, posts.id) < ($6::timestamptz, $7::uuid))
         ORDER BY posts.published_at DESC, posts.id DESC
         LIMIT $8
       )
       SELECT page.id AS post_id, page.account_id, page.published_at, page.external_post_id, page.manual_dedup_key, page.platform, ${prefixed("latest")}
       FROM page
       LEFT JOIN LATERAL (
         SELECT * FROM post_snapshots s WHERE s.post_id = page.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$4")}
         ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1
       ) latest ON true
       ORDER BY page.published_at DESC, page.id DESC`,
      [input.scopeId, input.from, input.to, input.knowledgeCutoffAt, input.accountId ?? null, after?.publishedAt ?? null, after?.id ?? null, limit + 1],
    );
    const items = rows.rows.slice(0, limit).map((record) => {
      const platform = record.platform as string;
      const latest = rowFrom(record, "latest");
      return {
        postId: record.post_id as string,
        accountId: record.account_id as string,
        platform,
        externalPostId: record.external_post_id as string | null,
        manualKey: record.manual_dedup_key as string | null,
        publishedAt: (record.published_at as Date).toISOString(),
        latestObservation: latest ? { snapshotId: latest.id, observedAt: latest.observed_at.toISOString(), source: { trust: latest.trust, sourceKind: latest.source_kind, sourceVersion: `${latest.source_version}:${latest.metric_schema_version}` } } : null,
        metrics: Object.fromEntries(POST_METRICS.map((metric) => {
          const value = latest ? exactMetric(latest, metric, platform) : null;
          return [metric, { value, reason: value !== null ? null : latest ? metricReason(latest, metric, platform) : "NO_OBSERVATION", display: displayOf(latest, metric) }];
        })) as Record<PostMetric, { value: string | null; reason: string | null; display: string | null }>,
      };
    });
    const last = items.at(-1);
    // Posts without a publication time belong to no range; they are listed apart instead of being dropped.
    const undated = await client.query<{ id: string; account_id: string; external_post_id: string | null; manual_dedup_key: string | null; total: number }>(
      `SELECT id, account_id, external_post_id, manual_dedup_key, count(*) OVER ()::int AS total FROM posts
       WHERE scope_id = $1 AND deletion_state = 'ACTIVE' AND published_at IS NULL AND discovered_at <= $2 AND ($3::uuid IS NULL OR account_id = $3)
       ORDER BY discovered_at DESC, id LIMIT ${MAX_UNDATED_POSTS}`,
      [input.scopeId, input.knowledgeCutoffAt, input.accountId ?? null],
    );
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      accountId: input.accountId ?? null,
      window: { from: input.from.toISOString(), to: input.to.toISOString() },
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      items,
      undated: { total: undated.rows[0]?.total ?? 0, items: undated.rows.map((row) => ({ postId: row.id, accountId: row.account_id, externalPostId: row.external_post_id, manualKey: row.manual_dedup_key })) },
      nextCursor: rows.rows.length > limit && last ? encodeKeyset("posts", last.publishedAt, last.postId) : null,
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
}
