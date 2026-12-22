import type pg from "pg";
import { ContractError, POST_COUNTERS, POST_METRICS, supportsMetric, type PostCounter, type PostMetric } from "@ca/contracts";
import { compareReadings, type CountPoint } from "@ca/domain";

/** The shared list (@ca/contracts). `core_engagements` is X likes + replies + reposts at one observation. */
export { POST_METRICS, type PostMetric };
export const COUNTER_COLUMNS = POST_COUNTERS;
export type CounterColumn = PostCounter;
/** Components of core engagement per platform; a platform that is not listed has no active definition. */
export const CORE_COMPONENTS: Readonly<Record<string, readonly CounterColumn[]>> = { x: ["likes", "replies", "reposts"] };

export function parsePostMetric(value: unknown): PostMetric {
  if (typeof value === "string" && (POST_METRICS as readonly string[]).includes(value)) return value as PostMetric;
  throw new ContractError("VALIDATION_ERROR");
}

export interface SnapshotRow extends Record<CounterColumn, string | null> {
  id: string;
  post_id: string;
  observed_at: Date;
  collected_at: Date;
  quality: string;
  metric_metadata: Record<string, { availability?: string; quality?: string; display?: string } | undefined>;
  source_kind: string;
  source_version: string;
  metric_schema_version: string;
  supersedes_snapshot_id: string | null;
  trust: "API_VERIFIED" | "SELF_REPORTED";
  /** A reading taken back: it holds no value and ends the one it supersedes. */
  withdrawn: boolean;
}

export const SNAPSHOT_COLUMNS = `id, post_id, observed_at, collected_at, ${POST_COUNTERS.map((name) => `${name}::text`).join(", ")}, quality::text,
  metric_metadata, source_kind::text, source_version, metric_schema_version, supersedes_snapshot_id, trust::text, withdrawn`;

/** Per-metric quality: the metric's own metadata wins; legacy rows fall back to the snapshot quality. */
export function metricQuality(row: SnapshotRow, column: CounterColumn): string {
  return row.metric_metadata[column]?.quality ?? row.quality;
}

/** Availability reason for one counter on one snapshot. A null column with no metadata was not returned. */
export function metricAvailability(row: SnapshotRow, column: CounterColumn): string {
  return row.metric_metadata[column]?.availability ?? (row[column] === null ? "NOT_RETURNED" : "PRESENT");
}

export function exactCounter(row: SnapshotRow, column: CounterColumn): string | null {
  return row[column] !== null && metricQuality(row, column) === "EXACT" ? row[column] : null;
}

/** Exact value of a metric at one snapshot, or null. Core engagement needs every component exact at the same snapshot. */
export function exactMetric(row: SnapshotRow, metric: PostMetric, platform: string): string | null {
  if (metric !== "core_engagements") return exactCounter(row, metric);
  const components = CORE_COMPONENTS[platform];
  if (!components) return null;
  const parts = components.map((column) => exactCounter(row, column));
  if (parts.some((part) => part === null)) return null;
  return parts.reduce((sum, part) => sum + BigInt(part!), 0n).toString();
}

/** Why a metric has no exact value at a snapshot (first non-exact component for core engagement). */
export function metricReason(row: SnapshotRow, metric: PostMetric, platform: string): string {
  if (metric === "core_engagements") {
    const components = CORE_COMPONENTS[platform];
    if (!components) return "DEFINITION_UNAVAILABLE";
    const missing = components.find((column) => exactCounter(row, column) === null);
    return missing ? `COMPONENT_${missing.toUpperCase()}_${columnReason(row, missing)}` : "PRESENT";
  }
  return row[metric] === null && !row.metric_metadata[metric] && !supportsMetric(platform, metric) ? "UNSUPPORTED" : columnReason(row, metric);
}

function columnReason(row: SnapshotRow, column: CounterColumn): string {
  const availability = metricAvailability(row, column);
  // Nobody was asked for a value a person left blank, so it is not something a source failed to provide.
  if (availability === "NOT_RETURNED" && row.trust === "SELF_REPORTED") return "NOT_ENTERED";
  if (availability !== "PRESENT") return availability;
  return metricQuality(row, column) === "EXACT" ? "PRESENT" : metricQuality(row, column);
}

/** Domain points for one metric. Trust plus source/schema version form the compatibility segment. */
export function metricPoints(rows: SnapshotRow[], metric: PostMetric, platform: string): CountPoint[] {
  return rows.map((row) => {
    const exactValue = exactMetric(row, metric, platform);
    return {
      id: row.id,
      observedAt: row.observed_at,
      collectedAt: row.collected_at,
      value: exactValue === null ? null : Number(exactValue),
      exactValue,
      sourceVersion: `${row.source_version}:${row.metric_schema_version}`,
      exact: exactValue !== null,
      trust: row.trust,
      supersedesId: row.supersedes_snapshot_id,
    };
  });
}

/**
 * Effective snapshots at a replay boundary: observed at or before asOf, learned at or before the
 * knowledge cutoff, and not superseded by a correction or withdrawal that is itself visible at that boundary.
 */
export function effectiveRows(rows: SnapshotRow[], asOf: Date, knowledgeCutoffAt: Date): SnapshotRow[] {
  const visible = rows.filter((row) => row.observed_at.getTime() <= asOf.getTime() && row.collected_at.getTime() <= knowledgeCutoffAt.getTime());
  const superseded = new Set(visible.map((row) => row.supersedes_snapshot_id).filter((id): id is string => Boolean(id)));
  return visible
    .filter((row) => !superseded.has(row.id) && !row.withdrawn)
    .sort((left, right) => compareReadings({ id: left.id, observedAt: left.observed_at, collectedAt: left.collected_at }, { id: right.id, observedAt: right.observed_at, collectedAt: right.collected_at }));
}

export interface ScopedPost {
  id: string;
  accountId: string;
  platform: string;
  publishedAt: Date | null;
  postKind: string;
}

/** A post in this scope; another scope's post id reads as not found. */
export async function scopedPost(client: pg.PoolClient, scopeId: string, postId: string): Promise<ScopedPost> {
  const post = await client.query<{ id: string; account_id: string; platform: string; published_at: Date | null; post_kind: string }>(
    `SELECT posts.id, posts.account_id, scope_accounts.platform, posts.published_at, COALESCE(posts.content_metadata ->> 'postKind', 'unclassified') AS post_kind
     FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id
     WHERE posts.id = $1 AND posts.scope_id = $2 AND posts.deletion_state = 'ACTIVE'`,
    [postId, scopeId],
  );
  const row = post.rows[0];
  if (!row) throw new ContractError("NOT_FOUND");
  return { id: row.id, accountId: row.account_id, platform: row.platform, publishedAt: row.published_at, postKind: row.post_kind };
}

/** Stored snapshots of the given posts visible at the replay boundary (corrections are resolved by the caller). */
export async function snapshotsFor(client: pg.PoolClient, scopeId: string, postIds: string[], asOf: Date, knowledgeCutoffAt: Date): Promise<Map<string, SnapshotRow[]>> {
  const byPost = new Map<string, SnapshotRow[]>(postIds.map((id) => [id, []]));
  if (postIds.length === 0) return byPost;
  const rows = await client.query<SnapshotRow>(
    `SELECT ${SNAPSHOT_COLUMNS} FROM post_snapshots
     WHERE scope_id = $1 AND post_id = ANY($2::uuid[]) AND observed_at <= $3 AND collected_at <= $4
     ORDER BY post_id, observed_at, collected_at, id`,
    [scopeId, postIds, asOf, knowledgeCutoffAt],
  );
  for (const row of rows.rows) byPost.get(row.post_id)?.push(row);
  return byPost;
}

/**
 * Reference snapshots bounded by age: a reference is only compared at ages up to the current post's age
 * plus the largest tolerance (2 h), so later observations are never loaded.
 */
export async function referenceSnapshots(client: pg.PoolClient, scopeId: string, references: Array<{ id: string; publishedAt: Date }>, maxAgeMs: number, asOf: Date, knowledgeCutoffAt: Date): Promise<Map<string, SnapshotRow[]>> {
  const byPost = new Map<string, SnapshotRow[]>(references.map((reference) => [reference.id, []]));
  if (references.length === 0 || maxAgeMs < 0) return byPost;
  const rows = await client.query<SnapshotRow>(
    `SELECT ${SNAPSHOT_COLUMNS.split(",").map((column) => `s.${column.trim()}`).join(", ")}
     FROM unnest($2::uuid[], $6::timestamptz[]) AS reference(id, published_at)
     JOIN post_snapshots s ON s.post_id = reference.id
     WHERE s.scope_id = $1 AND s.observed_at <= $3 AND s.collected_at <= $4
       AND s.observed_at <= reference.published_at + ($5::bigint * interval '1 millisecond')
     ORDER BY s.post_id, s.observed_at, s.collected_at, s.id`,
    [scopeId, references.map((reference) => reference.id), asOf, knowledgeCutoffAt, Math.ceil(maxAgeMs + 2 * 60 * 60 * 1000), references.map((reference) => reference.publishedAt)],
  );
  for (const row of rows.rows) byPost.get(row.post_id)?.push(row);
  return byPost;
}

/**
 * Post kind: no ingestion path classifies posts yet (X discovery keeps originals and quotes together), so
 * every post is "unclassified" unless content_metadata.postKind says otherwise, and cohorts pool them.
 *
 * Known v1 replay limits: deletion/merge state and a replaced publication time are current state, not
 * versioned by knowledge time, so a later deletion or merge can change a recomputed cohort. Saved reports
 * keep their original facts and evidence.
 *
 * Cohort candidates for a post (METRICS.md section 7): same scope, account and post kind, published
 * strictly earlier, known by the knowledge cutoff, most recent first, bounded by the lookback.
 */
export async function cohortCandidates(client: pg.PoolClient, scopeId: string, post: ScopedPost, knowledgeCutoffAt: Date, lookback: number): Promise<Array<{ id: string; publishedAt: Date }>> {
  if (!post.publishedAt) return [];
  const rows = await client.query<{ id: string; published_at: Date }>(
    `SELECT id, published_at FROM posts
     WHERE scope_id = $1 AND account_id = $2 AND deletion_state = 'ACTIVE' AND published_at < $3 AND id <> $4
       AND discovered_at <= $5 AND COALESCE(content_metadata ->> 'postKind', 'unclassified') = $6
     ORDER BY published_at DESC, id DESC
     LIMIT $7`,
    [scopeId, post.accountId, post.publishedAt, post.id, knowledgeCutoffAt, post.postKind, lookback],
  );
  return rows.rows.map((row) => ({ id: row.id, publishedAt: row.published_at }));
}
