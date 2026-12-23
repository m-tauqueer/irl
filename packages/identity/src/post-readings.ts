import type pg from "pg";
import { COUNTER_COLUMNS, CORE_COMPONENTS, type CounterColumn, type PostMetric } from "./analytics-points.js";

// SQL counterparts of analytics-points: the same exactness rule, the same definitions and the same reading order.

/** Rows visible at a replay boundary, neither withdrawn nor replaced by a correction or withdrawal visible there.
 * What is known now, without a boundary, is `inEffect`. */
export const EFFECTIVE = (alias: string, observedBound: string, cutoff: string) => `
  ${alias}.observed_at <= ${observedBound} AND ${alias}.collected_at <= ${cutoff}
  AND NOT ${alias}.withdrawn AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = ${alias}.id AND correction.observed_at <= ${observedBound} AND correction.collected_at <= ${cutoff})`;

/** cohort compatibility rule (domain sourceSegment): official by source and schema version; self-reported sources share a segment per schema. */
export function segmentOf(trust: string, sourceVersion: string, schemaVersion: string): string {
  return trust === "SELF_REPORTED" ? `SELF_REPORTED|self-reported:${schemaVersion}` : `${trust}|${sourceVersion}:${schemaVersion}`;
}
export const SAME_SEGMENT = (left: string, right: string) => `${left}.trust = ${right}.trust AND ${left}.metric_schema_version = ${right}.metric_schema_version AND (${left}.trust::text = 'SELF_REPORTED' OR ${left}.source_version = ${right}.source_version)`;

/** The exact stored count or NULL. numeric, because a sum of three bigints can leave the bigint range. */
function counterSql(alias: string, column: CounterColumn): string {
  // Column names come from this fixed list only, never from a request.
  if (!COUNTER_COLUMNS.includes(column)) throw new Error("unknown counter");
  return `CASE WHEN COALESCE(${alias}.metric_metadata -> '${column}' ->> 'quality', ${alias}.quality::text) = 'EXACT' THEN ${alias}.${column}::numeric END`;
}

/** Exact value of a metric at one snapshot, or NULL. NULL + n is NULL, so a missing part leaves core engagement missing. */
export function metricSql(alias: string, metric: PostMetric, platform: string): string {
  if (metric !== "core_engagements") return counterSql(alias, metric);
  const cases = Object.entries(CORE_COMPONENTS).map(([name, columns]) => `WHEN '${name}' THEN ${columns.map((column) => `(${counterSql(alias, column)})`).join(" + ")}`);
  return `CASE ${platform} ${cases.join(" ")} END`;
}

export interface StoredReading { snapshotId: string; observedAt: Date; value: string; segment: string }
export interface PostReading {
  last: StoredReading;
  /** The first exact reading, from the same source segment, at an earlier instant. */
  first: StoredReading | null;
  /** There is an earlier exact reading, but only from another source. */
  otherSourceBefore: boolean;
}

const COLUMNS = "s.id, s.observed_at, s.collected_at, s.trust, s.source_version, s.metric_schema_version";

/** `selected` must have id and platform. Adds last_*, and first_* when asked. */
export function readingLaterals(metric: PostMetric, bounds: { scope: string; asOf: string; cutoff: string }, selected: string, withFirst: boolean): string {
  const from = `FROM post_snapshots s WHERE s.post_id = ${selected}.id AND s.scope_id = ${bounds.scope} AND ${EFFECTIVE("s", bounds.asOf, bounds.cutoff)}`;
  const value = metricSql("s", metric, `${selected}.platform`);
  return `LEFT JOIN LATERAL (SELECT ${COLUMNS}, ${value} AS value ${from} AND (${value}) IS NOT NULL ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1) last_reading ON true
    ${withFirst ? `LEFT JOIN LATERAL (SELECT ${COLUMNS}, ${value} AS value ${from} AND (${value}) IS NOT NULL AND s.observed_at < last_reading.observed_at AND ${SAME_SEGMENT("s", "last_reading")} ORDER BY s.observed_at, s.collected_at DESC, s.id DESC LIMIT 1) first_reading ON true` : ""}`;
}

/** The latest exact reading of one metric for each post and, when asked, the first one. A post without any is left out. */
export async function postReadings(client: pg.PoolClient, input: { scopeId: string; posts: Array<{ postId: string; platform: string }>; metric: PostMetric; asOf: Date; knowledgeCutoffAt: Date; withFirst?: boolean }): Promise<Map<string, PostReading>> {
  if (input.posts.length === 0) return new Map();
  const withFirst = input.withFirst ?? false;
  const bounds = { scope: "$1", asOf: "$4", cutoff: "$5" };
  const pick = (alias: string) => ["id", "observed_at", "trust", "source_version", "metric_schema_version"].map((name) => `${alias}_reading.${name}${name === "trust" ? "::text" : ""} AS ${alias}_${name}`).join(", ") + `, ${alias}_reading.value::text AS ${alias}_value`;
  const value = metricSql("s", input.metric, "selected.platform");
  const rows = await client.query<Record<string, unknown>>(
    `SELECT selected.id AS post_id, ${pick("last")}${withFirst ? `, ${pick("first")},
       first_reading.id IS NULL AND EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = selected.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$4", "$5")} AND s.observed_at < last_reading.observed_at AND (${value}) IS NOT NULL) AS other_source` : ""}
     FROM unnest($2::uuid[], $3::text[]) AS selected(id, platform)
     ${readingLaterals(input.metric, bounds, "selected", withFirst)}
     WHERE last_reading.id IS NOT NULL`,
    [input.scopeId, input.posts.map((post) => post.postId), input.posts.map((post) => post.platform), input.asOf, input.knowledgeCutoffAt],
  );
  const reading = (row: Record<string, unknown>, alias: string): StoredReading => ({
    snapshotId: row[`${alias}_id`] as string, observedAt: row[`${alias}_observed_at`] as Date, value: row[`${alias}_value`] as string,
    segment: segmentOf(row[`${alias}_trust`] as string, row[`${alias}_source_version`] as string, row[`${alias}_metric_schema_version`] as string),
  });
  return new Map(rows.rows.map((row) => [row.post_id as string, { last: reading(row, "last"), first: withFirst && row.first_id ? reading(row, "first") : null, otherSourceBefore: row.other_source === true }]));
}

export interface PostRate { snapshotId: string; observedAt: Date; numerator: string; denominator: string }
/** SQL condition: every part of the engagement rate is exact at one snapshot. */
export const completeRateSql = (alias: string, platform: string) => `(${metricSql(alias, "core_engagements", platform)}) IS NOT NULL AND (${metricSql(alias, "impressions", platform)}) IS NOT NULL`;

/** Both sides of the engagement rate at each post's latest observation that has them all exact. */
export async function postRates(client: pg.PoolClient, input: { scopeId: string; posts: Array<{ postId: string; platform: string }>; asOf: Date; knowledgeCutoffAt: Date }): Promise<Map<string, PostRate>> {
  if (input.posts.length === 0) return new Map();
  const rows = await client.query<{ post_id: string; id: string; observed_at: Date; numerator: string; denominator: string }>(
    `SELECT selected.id AS post_id, rate.* FROM unnest($2::uuid[], $3::text[]) AS selected(id, platform)
     JOIN LATERAL (SELECT s.id, s.observed_at, (${metricSql("s", "core_engagements", "selected.platform")})::text AS numerator, (${metricSql("s", "impressions", "selected.platform")})::text AS denominator
       FROM post_snapshots s WHERE s.post_id = selected.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$4", "$5")} AND ${completeRateSql("s", "selected.platform")}
       ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1) rate ON true`,
    [input.scopeId, input.posts.map((post) => post.postId), input.posts.map((post) => post.platform), input.asOf, input.knowledgeCutoffAt],
  );
  return new Map(rows.rows.map((row) => [row.post_id, { snapshotId: row.id, observedAt: row.observed_at, numerator: row.numerator, denominator: row.denominator }]));
}
