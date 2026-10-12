import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { ANALYTICS_ALGORITHM, ANALYTICS_SCHEMA, followerChange, portfolioSum, postFacts, type CountPoint } from "@ca/domain";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

export function assertAnalyticsRange(from: Date, to: Date): void {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_RANGE_MS) {
    throw new ContractError("VALIDATION_ERROR");
  }
}

async function likesSeries(client: pg.PoolClient, scopeId: string, postId: string): Promise<CountPoint[]> {
  const post = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2", [postId, scopeId]);
  if (post.rowCount !== 1) throw new ContractError("NOT_FOUND");
  const rows = await client.query<{ id: string; observed_at: Date; collected_at: Date; likes: string | null; quality: string; supersedes_snapshot_id: string | null; trust: "API_VERIFIED" | "SELF_REPORTED" }>(
    `SELECT id, observed_at, collected_at, likes::text, quality, supersedes_snapshot_id, trust
     FROM post_snapshots WHERE post_id = $1 AND scope_id = $2`,
    [postId, scopeId],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    observedAt: row.observed_at,
    collectedAt: row.collected_at,
    value: row.likes === null ? null : Number(row.likes),
    exact: row.quality === "EXACT" && row.likes !== null,
    trust: row.trust,
    supersedesId: row.supersedes_snapshot_id,
  }));
}

export async function loadPostAnalytics(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
) {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const points = await likesSeries(client, input.scopeId, input.postId);
    const facts = postFacts({ points, asOf: input.asOf, knowledgeCutoffAt: input.knowledgeCutoffAt, engagement: [null], impressions: null });
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      postId: input.postId,
      asOf: input.asOf.toISOString(),
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      metric: "manual.likes.cumulative",
      value: facts.value === null ? null : String(facts.value),
      velocityPerHour: facts.velocity.value,
      velocityStatus: facts.velocity.status,
      intervalHours: facts.velocity.elapsedHours,
      accelerationPerHourSquared: facts.acceleration.value,
      accelerationStatus: facts.acceleration.status,
      engagementRate: facts.engagementRate.value,
      engagementRateStatus: facts.engagementRate.status,
      denominator: facts.engagementRate.denominator,
      evidenceIds: [facts.velocity.startId, facts.velocity.endId].filter((id): id is string => Boolean(id)),
      score: null,
      projection: null,
    };
  });
}

export async function saveAnalysisReport(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
): Promise<{ reportId: string }> {
  const facts = await loadPostAnalytics(pool, input);
  const reportId = randomUUID();
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    await client.query(
      `INSERT INTO analysis_reports (id, scope_id, subject_type, subject_id, requested_by_user_id, facts_schema_version, algorithm_version, evidence_snapshot_ids, as_of, knowledge_cutoff_at, template_version, input_hash, state, validated_output, usage)
       VALUES ($1, $2, 'post', $3, $4, $5, $6, $7::jsonb, $8, $9, $5, $10, 'READY', $11::jsonb, '{}'::jsonb)`,
      [reportId, input.scopeId, input.postId, input.actorUserId, ANALYTICS_SCHEMA, ANALYTICS_ALGORITHM, JSON.stringify(facts.evidenceIds), input.asOf, input.knowledgeCutoffAt, createHash("sha256").update(JSON.stringify(facts)).digest("hex"), JSON.stringify(facts)],
    );
  });
  return { reportId };
}

export async function readAnalysisReport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; reportId: string }): Promise<unknown> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const row = await client.query<{ validated_output: unknown }>(
      "SELECT validated_output FROM analysis_reports WHERE id = $1 AND scope_id = $2",
      [input.reportId, input.scopeId],
    );
    if (!row.rows[0]) throw new ContractError("NOT_FOUND");
    return row.rows[0].validated_output;
  });
}

export async function audienceChange(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; from: Date; to: Date },
) {
  assertAnalyticsRange(input.from, input.to);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ observed_at: Date; followers: string | null }>(
      `SELECT DISTINCT ON (observed_at) observed_at, followers::text FROM account_snapshots
       WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at <= $4 AND quality = 'EXACT'
       ORDER BY observed_at, collected_at DESC`,
      [input.accountId, input.scopeId, input.from, input.to],
    );
    const first = rows.rows[0];
    const last = rows.rows.at(-1);
    const startValue = first?.followers == null ? null : Number(first.followers);
    const endValue = last && first && last !== first && last.followers != null ? Number(last.followers) : null;
    const elapsed = first && last ? (last.observed_at.getTime() - first.observed_at.getTime()) / 3600000 : 0;
    const change = followerChange(startValue, endValue, elapsed);
    return { ...change, conversion: null, points: rows.rows.length };
  });
}

export async function overviewTotals(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; from: Date; to: Date },
) {
  assertAnalyticsRange(input.from, input.to);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; likes: string | null }>(
      `SELECT DISTINCT ON (posts.id) posts.id, post_snapshots.likes::text
       FROM posts JOIN post_snapshots ON post_snapshots.post_id = posts.id AND post_snapshots.scope_id = posts.scope_id
       WHERE posts.scope_id = $1 AND post_snapshots.observed_at >= $2 AND post_snapshots.observed_at <= $3 AND post_snapshots.quality = 'EXACT'
       ORDER BY posts.id, post_snapshots.observed_at DESC`,
      [input.scopeId, input.from, input.to],
    );
    return portfolioSum(rows.rows.map((row) => ({ id: row.id, latest: row.likes === null ? null : Number(row.likes), numerator: null, denominator: null })));
  });
}
