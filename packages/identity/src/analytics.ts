import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { ANALYTICS_ALGORITHM, ANALYTICS_SCHEMA, coreEngagement, followerChange, portfolioSum, postFacts, visiblePoints, type CountPoint } from "@ca/domain";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

export function assertAnalyticsRange(from: Date, to: Date): void {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_RANGE_MS) {
    throw new ContractError("VALIDATION_ERROR");
  }
}

function numberOrNull(value: string | null): number | null {
  return value === null ? null : Number(value);
}

async function postRows(client: pg.PoolClient, scopeId: string, postId: string) {
  const post = await client.query<{ platform: string }>(
    `SELECT scope_accounts.platform FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id
     WHERE posts.id = $1 AND posts.scope_id = $2 AND posts.deletion_state = 'ACTIVE'`,
    [postId, scopeId],
  );
  if (!post.rows[0]) throw new ContractError("NOT_FOUND");
  const rows = await client.query<{ id: string; observed_at: Date; collected_at: Date; likes: string | null; replies: string | null; reposts: string | null; impressions: string | null; quality: string; metric_metadata: Record<string, { quality?: string }>; source_version: string; metric_schema_version: string; supersedes_snapshot_id: string | null; trust: "API_VERIFIED" | "SELF_REPORTED" }>(
    `SELECT id, observed_at, collected_at, likes::text, replies::text, reposts::text, impressions::text, quality, metric_metadata, source_version, metric_schema_version, supersedes_snapshot_id, trust
     FROM post_snapshots WHERE post_id = $1 AND scope_id = $2`,
    [postId, scopeId],
  );
  return { platform: post.rows[0].platform, rows: rows.rows };
}

export async function loadPostAnalytics(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
) {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const loaded = await postRows(client, input.scopeId, input.postId);
    const points: CountPoint[] = loaded.rows.map((row) => ({
      id: row.id,
      observedAt: row.observed_at,
      collectedAt: row.collected_at,
      value: numberOrNull(row.likes),
      exactValue: row.likes,
      sourceVersion: `${row.source_version}:${row.metric_schema_version}`,
      exact: (row.metric_metadata.likes?.quality ?? row.quality) === "EXACT" && row.likes !== null,
      trust: row.trust,
      supersedesId: row.supersedes_snapshot_id,
    }));
    const visible = loaded.rows.filter((row) => row.observed_at <= input.asOf && row.collected_at <= input.knowledgeCutoffAt);
    const superseded = new Set(visible.map((row) => row.supersedes_snapshot_id));
    const latest = visible.filter((row) => !superseded.has(row.id)).sort((left, right) => left.observed_at.getTime() - right.observed_at.getTime() || left.collected_at.getTime() - right.collected_at.getTime() || left.id.localeCompare(right.id)).at(-1);
    const exactLatest = visiblePoints(points, input.asOf, input.knowledgeCutoffAt).at(-1);
    const engagement = loaded.platform === "x" ? [numberOrNull(latest?.likes ?? null), numberOrNull(latest?.replies ?? null), numberOrNull(latest?.reposts ?? null)] : [null];
    const impressions = numberOrNull(latest?.impressions ?? null);
    const core = coreEngagement(engagement);
    const coreExact = loaded.platform === "x" && latest?.likes != null && latest.replies != null && latest.reposts != null
      ? BigInt(latest.likes) + BigInt(latest.replies) + BigInt(latest.reposts) : null;
    const facts = postFacts({ points, asOf: input.asOf, knowledgeCutoffAt: input.knowledgeCutoffAt, engagement, impressions });
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      postId: input.postId,
      asOf: input.asOf.toISOString(),
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      metric: loaded.platform === "x" ? "x.likes.cumulative" : "manual.likes.cumulative",
      coreEngagement: coreExact === null ? null : Number.isSafeInteger(Number(coreExact)) ? Number(coreExact) : coreExact.toString(),
      coreEngagementStatus: core.status,
      value: exactLatest?.exactValue ?? null,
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
    const account = await client.query("SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (account.rowCount !== 1) throw new ContractError("NOT_FOUND");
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
    if (first?.followers != null && last?.followers != null && elapsed > 0) {
      const net = BigInt(last.followers) - BigInt(first.followers);
      return { ...change, net: Number.isSafeInteger(Number(net)) ? Number(net) : net.toString(), velocity: Math.round(Number(net) / elapsed * 10000) / 10000, conversion: null, points: rows.rows.length };
    }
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
       WHERE posts.scope_id = $1 AND post_snapshots.observed_at >= $2 AND post_snapshots.observed_at <= $3 AND COALESCE(post_snapshots.metric_metadata -> 'likes' ->> 'quality', post_snapshots.quality::text) = 'EXACT'
         AND posts.deletion_state = 'ACTIVE'
         AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = post_snapshots.id AND correction.observed_at <= $3 AND correction.collected_at <= clock_timestamp())
       ORDER BY posts.id, post_snapshots.observed_at DESC, post_snapshots.collected_at DESC, post_snapshots.id`,
      [input.scopeId, input.from, input.to],
    );
    const totals = portfolioSum(rows.rows.map((row) => ({ id: row.id, latest: row.likes === null ? null : Number(row.likes), numerator: null, denominator: null })));
    const values = rows.rows.filter((row) => row.likes !== null);
    const total = values.reduce((sum, row) => sum + BigInt(row.likes!), 0n);
    return { ...totals, lifetimeSum: values.length === 0 ? null : Number.isSafeInteger(Number(total)) ? Number(total) : total.toString() };
  });
}
