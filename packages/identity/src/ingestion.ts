import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { assertObservationTime, assertSourceAttribution, classifyProviderFailure, metricColumns, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";

interface DiscoveryPost {
  externalPostId: string;
  publishedAt: Date | null;
  observedAt: Date;
  collectedAt: Date;
  observationKey: string;
  metrics: MetricDraft[];
}

async function fence(client: pg.PoolClient, input: { scopeId: string; accountId: string; bindingId: string; generation: number }): Promise<void> {
  const account = await client.query<{ generation: number; connection_status: string }>(
    "SELECT generation, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
    [input.accountId, input.scopeId],
  );
  const binding = await client.query<{ superseded_at: Date | null }>(
    "SELECT superseded_at FROM collector_bindings WHERE id = $1 AND account_id = $2 AND scope_id = $3",
    [input.bindingId, input.accountId, input.scopeId],
  );
  const row = account.rows[0];
  if (!row || !binding.rows[0] || binding.rows[0].superseded_at || row.generation !== input.generation || row.connection_status === "DISCONNECTED" || row.connection_status === "DELETING") {
    throw new ContractError("CONFLICT");
  }
}

async function actor(client: pg.PoolClient, input: { actorUserId?: string; workerId?: string; scopeId: string }): Promise<void> {
  if (input.actorUserId) {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    return;
  }
  if (!input.workerId) throw new ContractError("UNAUTHENTICATED");
}

export async function commitDiscoveryPage(
  pool: pg.Pool,
  input: {
    actorUserId?: string;
    workerId?: string;
    scopeId: string;
    accountId: string;
    bindingId: string;
    generation: number;
    pageCursor: string | null;
    nextCursor: string;
    posts: DiscoveryPost[];
    beforeCheckpoint?: () => void;
  },
): Promise<{ runId: string; postIds: string[] }> {
  return withTransaction(pool, async (client) => {
    await actor(client, input);
    await fence(client, input);
    const checkpoint = await client.query<{ discovery_checkpoint: { nextCursor?: string } | null }>(
      "SELECT discovery_checkpoint FROM scope_accounts WHERE id = $1 AND scope_id = $2",
      [input.accountId, input.scopeId],
    );
    const expected = checkpoint.rows[0]?.discovery_checkpoint?.nextCursor ?? null;
    if (expected !== input.pageCursor) throw new ContractError("CONFLICT");
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at)
       VALUES ($1, $2, $3, 'DISCOVERY', $4, $5, $6, 'SUCCEEDED', clock_timestamp(), clock_timestamp())`,
      [runId, input.scopeId, input.accountId, input.actorUserId ?? null, `discovery:${input.accountId}:${input.pageCursor ?? "start"}`, input.generation],
    );
    const postIds: string[] = [];
    for (const post of input.posts) {
      assertSourceAttribution("official", "OFFICIAL_API");
      assertObservationTime({ publishedAt: post.publishedAt, observedAt: post.observedAt, collectedAt: post.collectedAt });
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source)
         VALUES ($1, $2, $3, $4, $5, $6, 'OFFICIAL_API')
         ON CONFLICT (account_id, external_post_id) WHERE external_post_id IS NOT NULL DO NOTHING
         RETURNING id`,
        [randomUUID(), input.scopeId, input.accountId, post.externalPostId, post.publishedAt, post.observedAt],
      );
      const existing = inserted.rows[0] ?? (await client.query<{ id: string }>(
        "SELECT id FROM posts WHERE account_id = $1 AND scope_id = $2 AND external_post_id = $3",
        [input.accountId, input.scopeId, post.externalPostId],
      )).rows[0];
      if (!existing) throw new ContractError("CONFLICT");
      postIds.push(existing.id);
      const metrics = metricColumns(post.metrics, "official", "post");
      const quality = post.metrics.some((metric) => metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT";
      await client.query(
        `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, impressions, likes, replies, reposts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', $10, 'observation-manual-stub-v1', $16, $11::jsonb, $12, $13, $14, $15)
         ON CONFLICT (observation_key) DO NOTHING`,
        [
          randomUUID(), input.scopeId, input.accountId, existing.id, input.bindingId, runId, post.observationKey,
          post.observedAt, post.collectedAt, "official", JSON.stringify(metrics.metadata),
          metrics.columns.impressions ?? null, metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null, quality,
        ],
      );
    }
    input.beforeCheckpoint?.();
    await client.query(
      "UPDATE scope_accounts SET discovery_checkpoint = $3::jsonb WHERE id = $1 AND scope_id = $2",
      [input.accountId, input.scopeId, JSON.stringify({ pageCursor: input.pageCursor, nextCursor: input.nextCursor })],
    );
    return { runId, postIds };
  });
}

export async function recordCollectionFailure(
  pool: pg.Pool,
  input: {
    actorUserId?: string;
    workerId?: string;
    scopeId: string;
    accountId: string;
    bindingId: string;
    generation: number;
    status: number;
    retryAfterSeconds?: number | null;
    postId?: string;
    idempotencyKey: string;
  },
): Promise<{ kind: string; retryAfterMs: number | null }> {
  const failure = classifyProviderFailure({ status: input.status, retryAfterSeconds: input.retryAfterSeconds });
  await withTransaction(pool, async (client) => {
    await actor(client, input);
    await fence(client, input);
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at, failure_reason)
       VALUES ($1, $2, $3, 'COLLECT', $4, $5, $6, 'FAILED', clock_timestamp(), clock_timestamp(), $7)`,
      [runId, input.scopeId, input.accountId, input.actorUserId ?? null, input.idempotencyKey, input.generation, failure.kind],
    );
    await client.query(
      `INSERT INTO request_attempts (id, run_id, scope_id, account_id, endpoint_family, attempt_identity, dispatched_at, outcome, resource_estimate, rate_limit_metadata, reconciliation_state)
       VALUES ($1, $2, $3, $4, 'metrics', $5, clock_timestamp(), $6, '{}'::jsonb, $7::jsonb, 'RELEASED')`,
      [randomUUID(), runId, input.scopeId, input.accountId, input.idempotencyKey, failure.kind, JSON.stringify({ retryAfterMs: failure.retryAfterMs })],
    );
    if (failure.deletionState === "DELETED" && input.postId) {
      const updated = await client.query(
        "UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1 AND account_id = $2 AND scope_id = $3",
        [input.postId, input.accountId, input.scopeId],
      );
      if (updated.rowCount !== 1) throw new ContractError("NOT_FOUND");
    }
    if (failure.connectionStatus === "REAUTH_REQUIRED") {
      await client.query(
        "UPDATE scope_accounts SET connection_status = 'REAUTH_REQUIRED' WHERE id = $1 AND scope_id = $2 AND connection_status = 'ACTIVE'",
        [input.accountId, input.scopeId],
      );
    }
  });
  return { kind: failure.kind, retryAfterMs: failure.retryAfterMs };
}

export async function appendSnapshotCorrection(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; bindingId: string; postId: string; supersedesSnapshotId: string; observedAt: Date; collectedAt: Date; observationKey: string; metrics: MetricDraft[] },
): Promise<{ snapshotId: string }> {
  assertObservationTime({ observedAt: input.observedAt, collectedAt: input.collectedAt });
  assertSourceAttribution("manual", "MANUAL");
  const metrics = metricColumns(input.metrics, "manual", "post");
  const snapshotId = randomUUID();
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const original = await client.query<{ likes: string | null; observed_at: Date; source_kind: string; trust: string }>(
      "SELECT likes::text, observed_at, source_kind, trust FROM post_snapshots WHERE id = $1 AND account_id = $2 AND scope_id = $3 AND post_id = $4 FOR UPDATE",
      [input.supersedesSnapshotId, input.accountId, input.scopeId, input.postId],
    );
    if (!original.rows[0]) throw new ContractError("NOT_FOUND");
    if (original.rows[0].source_kind === "OFFICIAL_API" || original.rows[0].trust !== "SELF_REPORTED" || original.rows[0].observed_at.getTime() !== input.observedAt.getTime()) throw new ContractError("VALIDATION_ERROR");
    const revision = await client.query("SELECT 1 FROM post_snapshots WHERE supersedes_snapshot_id = $1", [input.supersedesSnapshotId]);
    if (revision.rowCount) throw new ContractError("CONFLICT");
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, finished_at)
       VALUES ($1, $2, $3, 'CORRECTION', $4, $5, 1, 'SUCCEEDED', clock_timestamp())`,
      [runId, input.scopeId, input.accountId, input.actorUserId, input.observationKey],
    );
    await client.query(
      `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, impressions, likes, replies, reposts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', $16, $10::jsonb, $11, $12, $13, $14, $15)`,
      [snapshotId, input.scopeId, input.accountId, input.postId, input.bindingId, runId, input.observationKey, input.observedAt, input.collectedAt, JSON.stringify(metrics.metadata), input.supersedesSnapshotId, metrics.columns.impressions ?? null, metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null, input.metrics.some((metric) => metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT"],
    );
  });
  return { snapshotId };
}

export function rejectInvalidAttribution(writer: "official" | "manual", sourceKind: "OFFICIAL_API" | "MANUAL" | "IMPORT"): void {
  try {
    assertSourceAttribution(writer, sourceKind);
  } catch (error) {
    if (error instanceof SchemaError) throw new ContractError("VALIDATION_ERROR");
    throw error;
  }
}
