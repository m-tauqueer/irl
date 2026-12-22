import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { assertObservationTime, assertSourceAttribution, classifyProviderFailure, metricColumns, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";
import { adoptReportedPost } from "./reported-posts.js";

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

async function actor(client: pg.PoolClient, input: { actorUserId?: string; workerId?: string; requesterUserId?: string; scopeId: string }): Promise<void> {
  if (input.actorUserId) {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    return;
  }
  if (!input.workerId) throw new ContractError("UNAUTHENTICATED");
  // The worker commits what a member asked for; the member must still be allowed to ask.
  if (input.requesterUserId) await authorize(client, input.requesterUserId, input.scopeId, "refresh");
}

interface DiscoveryCheckpoint {
  pass?: number;
  pageCursor?: string | null;
  nextCursor?: string | null;
  /** True once a page with no next cursor committed: the pass reached the end of the provider list. */
  complete?: boolean;
  /** Pages committed in this pass. */
  pages?: number;
}

/**
 * Start a new discovery pass from the top of the provider's list within the current generation.
 * The checkpoint keeps an increasing pass number, so the new pass's pages get fresh run keys, while
 * scoped observation keys keep replayed results from duplicating snapshots. Scheduling when to start
 * a pass belongs to P04 polling; this is only the checkpoint contract.
 */
export async function resetDiscoveryCheckpoint(
  pool: pg.Pool,
  input: { actorUserId?: string; workerId?: string; scopeId: string; accountId: string; bindingId: string; generation: number },
): Promise<{ pass: number }> {
  return withTransaction(pool, (client) => resetDiscoveryCheckpointWith(client, input));
}

/** resetDiscoveryCheckpoint inside the caller's transaction (the scheduler's tick). */
export async function resetDiscoveryCheckpointWith(
  client: pg.PoolClient,
  input: { actorUserId?: string; workerId?: string; scopeId: string; accountId: string; bindingId: string; generation: number },
): Promise<{ pass: number }> {
  await actor(client, input);
  await fence(client, input);
  const current = await client.query<{ discovery_checkpoint: DiscoveryCheckpoint | null }>(
    "SELECT discovery_checkpoint FROM scope_accounts WHERE id = $1 AND scope_id = $2",
    [input.accountId, input.scopeId],
  );
  const pass = (current.rows[0]?.discovery_checkpoint?.pass ?? 0) + 1;
  await client.query(
    "UPDATE scope_accounts SET discovery_checkpoint = $3::jsonb WHERE id = $1 AND scope_id = $2",
    [input.accountId, input.scopeId, JSON.stringify({ pass, pageCursor: null, nextCursor: null, complete: false })],
  );
  return { pass };
}

export async function commitDiscoveryPage(
  pool: pg.Pool,
  input: {
    actorUserId?: string;
    workerId?: string;
    /** The person whose refresh the worker is committing. */
    requesterUserId?: string;
    scopeId: string;
    accountId: string;
    bindingId: string;
    generation: number;
    /** The adapter that read this page. */
    sourceVersion?: string;
    pageCursor: string | null;
    /** Null on the last page of a pass. */
    nextCursor: string | null;
    posts: DiscoveryPost[];
    beforeCheckpoint?: () => void;
  },
): Promise<{ runId: string; postIds: string[]; skippedBeforeCutoff: number; skippedInactive: number }> {
  return withTransaction(pool, async (client) => {
    await actor(client, input);
    await fence(client, input);
    const checkpoint = await client.query<{ discovery_checkpoint: DiscoveryCheckpoint | null; eligible_posts_since: Date }>(
      "SELECT discovery_checkpoint, eligible_posts_since FROM scope_accounts WHERE id = $1 AND scope_id = $2",
      [input.accountId, input.scopeId],
    );
    // Pages commit strictly in cursor order. A replayed, skipped-ahead or out-of-order page is refused,
    // and a completed pass accepts no further page until resetDiscoveryCheckpoint starts the next pass.
    if (checkpoint.rows[0]?.discovery_checkpoint?.complete) throw new ContractError("CONFLICT");
    const expected = checkpoint.rows[0]?.discovery_checkpoint?.nextCursor ?? null;
    if (expected !== input.pageCursor) throw new ContractError("CONFLICT");
    const eligibleSince = checkpoint.rows[0]!.eligible_posts_since;
    const pass = checkpoint.rows[0]?.discovery_checkpoint?.pass ?? 0;
    const runId = randomUUID();
    const run = await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at)
       VALUES ($1, $2, $3, 'DISCOVERY', $4, $5, $6, 'SUCCEEDED', clock_timestamp(), clock_timestamp())
       ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
      [runId, input.scopeId, input.accountId, input.actorUserId ?? null, `discovery:${input.accountId}:${input.generation}:${pass}:${JSON.stringify(input.pageCursor)}`, input.generation],
    );
    // A provider cursor that revisits an already committed page is a conflict, not a second run.
    if (run.rowCount !== 1) throw new ContractError("CONFLICT");
    const postIds: string[] = [];
    let skippedBeforeCutoff = 0;
    let skippedInactive = 0;
    for (const post of input.posts) {
      assertSourceAttribution("official", "OFFICIAL_API");
      assertObservationTime({ publishedAt: post.publishedAt, observedAt: post.observedAt, collectedAt: post.collectedAt });
      if (!post.observationKey) throw new ContractError("VALIDATION_ERROR");
      // A page that crosses the cutoff still commits: older results are counted and skipped.
      if (post.publishedAt && post.publishedAt.getTime() < eligibleSince.getTime()) {
        skippedBeforeCutoff += 1;
        continue;
      }
      await adoptReportedPost(client, { scopeId: input.scopeId, accountId: input.accountId, externalPostId: post.externalPostId });
      // Results can arrive out of order: keep the earliest observation as the discovery time.
      // A provider publication time replaces a self-reported one; a missing one never erases it, and a
      // later time never moves past an observation already stored for the post.
      const upserted = await client.query<{ id: string; published_at: Date | null; deletion_state: string }>(
        `INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source)
         VALUES ($1, $2, $3, $4, $5, $6, 'OFFICIAL_API')
         ON CONFLICT (account_id, external_post_id) WHERE external_post_id IS NOT NULL
         DO UPDATE SET discovered_at = LEAST(posts.discovered_at, EXCLUDED.discovered_at),
                       published_at = CASE
                         WHEN EXCLUDED.published_at IS NULL THEN posts.published_at
                         WHEN EXISTS (SELECT 1 FROM post_snapshots WHERE post_snapshots.post_id = posts.id AND post_snapshots.observed_at < EXCLUDED.published_at)
                           THEN posts.published_at
                         ELSE EXCLUDED.published_at
                       END
         RETURNING id, published_at, deletion_state`,
        [randomUUID(), input.scopeId, input.accountId, post.externalPostId, post.publishedAt, post.observedAt],
      );
      const existing = upserted.rows[0];
      if (!existing) throw new ContractError("CONFLICT");
      // A post already marked DELETED or MERGED keeps its history but receives no new observations.
      if (existing.deletion_state !== "ACTIVE") {
        skippedInactive += 1;
        continue;
      }
      // An observation can never precede the stored publication time.
      if (existing.published_at && post.observedAt.getTime() < existing.published_at.getTime()) throw new ContractError("VALIDATION_ERROR");
      postIds.push(existing.id);
      // A post listed without a single count is known, but nothing was measured: no snapshot, no freshness.
      if (!post.metrics.some((metric) => metric.availability === "PRESENT")) continue;
      const metrics = metricColumns(post.metrics, "official", "post");
      const quality = post.metrics.some((metric) => metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT";
      // Provider observation keys are scoped to this account, so equal keys elsewhere never collide.
      const observationKey = createHash("sha256").update(JSON.stringify(["official", input.scopeId, input.accountId, post.observationKey])).digest("hex");
      const inserted = await client.query(
        `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, impressions, likes, replies, reposts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', $10, 'observation-manual-stub-v1', $16, $11::jsonb, $12, $13, $14, $15)
         ON CONFLICT (observation_key) DO NOTHING`,
        [
          randomUUID(), input.scopeId, input.accountId, existing.id, input.bindingId, runId, observationKey,
          post.observedAt, post.collectedAt, input.sourceVersion ?? "official", JSON.stringify(metrics.metadata),
          metrics.columns.impressions ?? null, metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null, quality,
        ],
      );
      if (inserted.rowCount !== 1) {
        // A replayed key is a no-op only when it describes the same observation.
        const prior = await client.query<{ post_id: string; observed_at: Date; metric_metadata: unknown }>(
          "SELECT post_id, observed_at, metric_metadata FROM post_snapshots WHERE observation_key = $1 AND scope_id = $2 AND account_id = $3",
          [observationKey, input.scopeId, input.accountId],
        );
        const same = prior.rows[0];
        if (!same || same.post_id !== existing.id || same.observed_at.getTime() !== post.observedAt.getTime() || !isDeepStrictEqual(same.metric_metadata, JSON.parse(JSON.stringify(metrics.metadata)))) {
          throw new ContractError("CONFLICT");
        }
      }
    }
    await client.query("UPDATE collection_runs SET result_counts = $2::jsonb WHERE id = $1", [runId, JSON.stringify({ posts: postIds.length, skippedBeforeCutoff, skippedInactive })]);
    input.beforeCheckpoint?.();
    await client.query(
      "UPDATE scope_accounts SET discovery_checkpoint = $3::jsonb WHERE id = $1 AND scope_id = $2",
      [input.accountId, input.scopeId, JSON.stringify({ pass, pageCursor: input.pageCursor, nextCursor: input.nextCursor, complete: input.nextCursor === null, pages: (checkpoint.rows[0]?.discovery_checkpoint?.pages ?? 0) + 1 })],
    );
    await client.query("UPDATE scope_accounts SET tracking_started_at = COALESCE(tracking_started_at, $3) WHERE id = $1 AND scope_id = $2 AND $4", [input.accountId, input.scopeId, input.posts[0]?.observedAt ?? null, postIds.length > 0]);
    return { runId, postIds, skippedBeforeCutoff, skippedInactive };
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
    // Instagram has views, not impressions, in corrections as in first entries.
    const owner = await client.query<{ platform: string }>("SELECT platform FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (owner.rows[0]?.platform === "instagram" && input.metrics.some((metric) => metric.name === "impressions" && metric.availability === "PRESENT")) throw new ContractError("VALIDATION_ERROR");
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
