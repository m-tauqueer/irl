import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { assertObservationTime, metricColumns, type CollectionPurpose, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";

// Durable collection runs and snapshot persistence (P04.S03). Every write re-checks the account generation,
// binding and connection; a user-requested write also re-checks the requester's current permission.

export interface CollectionTarget {
  scopeId: string;
  accountId: string;
  generation: number;
  actorUserId?: string;
}

export interface LoadedTarget {
  bindingId: string;
  adapterVersion: string;
  capabilityVersion: string;
  checkpoint: { pass?: number; pageCursor?: string | null; nextCursor?: string | null; complete?: boolean; pages?: number } | null;
}

async function fenceTarget(client: pg.PoolClient, target: CollectionTarget, lock: "FOR UPDATE" | "FOR SHARE"): Promise<LoadedTarget> {
  if (target.actorUserId) await authorize(client, target.actorUserId, target.scopeId, "refresh");
  else {
    const scope = await client.query("SELECT 1 FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE' FOR SHARE", [target.scopeId]);
    if (scope.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
  }
  const account = await client.query<{ generation: number; connection_status: string; discovery_checkpoint: LoadedTarget["checkpoint"] }>(
    `SELECT generation, connection_status, discovery_checkpoint FROM scope_accounts WHERE id = $1 AND scope_id = $2 ${lock}`,
    [target.accountId, target.scopeId],
  );
  const row = account.rows[0];
  if (!row) throw new ContractError("NOT_FOUND");
  if (row.generation !== target.generation || row.connection_status === "DISCONNECTED" || row.connection_status === "DELETING") throw new ContractError("CONFLICT");
  if (row.connection_status === "REAUTH_REQUIRED") throw new ContractError("REAUTH_REQUIRED");
  if (row.connection_status !== "ACTIVE") throw new ContractError("CAPABILITY_UNAVAILABLE");
  const binding = await client.query<{ id: string; adapter_version: string; capability_version: string }>(
    `SELECT id, adapter_version, capability_version FROM collector_bindings
     WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [target.accountId, target.scopeId],
  );
  const bound = binding.rows[0];
  if (!bound) throw new ContractError("CAPABILITY_UNAVAILABLE");
  return { bindingId: bound.id, adapterVersion: bound.adapter_version, capabilityVersion: bound.capability_version, checkpoint: row.discovery_checkpoint };
}

export async function loadCollectionTarget(pool: pg.Pool, target: CollectionTarget): Promise<LoadedTarget> {
  return withTransaction(pool, (client) => fenceTarget(client, target, "FOR SHARE"));
}

export interface OpenRun {
  runId: string;
  state: "RUNNING" | "SUCCEEDED";
  captured: unknown;
}

/**
 * Opens (or resumes) the one run for a collection operation. Each delivery records a new attempt time;
 * a run that already succeeded is returned as is, so a repeated delivery does no work.
 */
export async function openCollectionRun(
  pool: pg.Pool,
  input: CollectionTarget & { operationId: string; purpose: CollectionPurpose; trigger: "SCHEDULED" | "REFRESH"; now: Date },
): Promise<OpenRun> {
  return withTransaction(pool, async (client) => {
    await fenceTarget(client, input, "FOR SHARE");
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, purpose)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'RUNNING', $8, $9)
       ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
      [randomUUID(), input.scopeId, input.accountId, input.trigger, input.actorUserId ?? null, `operation:${input.operationId}`, input.generation, input.now, input.purpose],
    );
    const run = await client.query<{ id: string; account_id: string; purpose: string | null; state: string; checkpoints: { captured?: unknown } }>(
      "SELECT id, account_id, purpose, state, checkpoints FROM collection_runs WHERE scope_id = $1 AND idempotency_key = $2 FOR UPDATE",
      [input.scopeId, `operation:${input.operationId}`],
    );
    const row = run.rows[0];
    if (!row || row.account_id !== input.accountId || row.purpose !== input.purpose) throw new ContractError("CONFLICT");
    if (row.state === "SUCCEEDED") return { runId: row.id, state: "SUCCEEDED" as const, captured: null };
    await client.query("UPDATE collection_runs SET state = 'RUNNING', started_at = $2, finished_at = NULL WHERE id = $1", [row.id, input.now]);
    return { runId: row.id, state: "RUNNING" as const, captured: row.checkpoints?.captured ?? null };
  });
}

/** Stores a provider response before persistence, so a database failure never repeats the provider call. */
export async function captureCollectionResponse(pool: pg.Pool, input: { scopeId: string; runId: string; captured: unknown }): Promise<void> {
  const updated = await pool.query(
    "UPDATE collection_runs SET checkpoints = jsonb_set(checkpoints, '{captured}', $3::jsonb) WHERE id = $1 AND scope_id = $2 AND state = 'RUNNING'",
    [input.runId, input.scopeId, JSON.stringify(input.captured)],
  );
  if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
}

/**
 * Records a failed attempt. No snapshot is written, so a failure never reads as zero. A throttle holds the
 * account until retry-after; a permission failure requires reauthorization; a deleted post is marked deleted.
 */
export async function failCollectionRun(
  pool: pg.Pool,
  input: { scopeId: string; accountId: string; runId: string; reason: string; now: Date; generation: number; holdUntil?: Date | null; reauthorize?: boolean; clearCapture?: boolean; onlyIfRunning?: boolean },
): Promise<void> {
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE collection_runs SET state = 'FAILED', finished_at = $3, failure_reason = $4,
              checkpoints = CASE WHEN $5 THEN checkpoints - 'captured' ELSE checkpoints END
       WHERE id = $1 AND scope_id = $2 AND state <> 'SUCCEEDED' AND (NOT $6 OR state = 'RUNNING')`,
      [input.runId, input.scopeId, input.now, input.reason.slice(0, 64), input.clearCapture ?? false, input.onlyIfRunning ?? false],
    );
    // Holds and reauthorization apply only to the generation that made the call: a late failure from a
    // replaced connection never marks the reconnected account.
    if (input.holdUntil) {
      await client.query(
        "UPDATE scope_accounts SET collection_not_before = GREATEST(COALESCE(collection_not_before, $3), $3) WHERE id = $1 AND scope_id = $2 AND generation = $4",
        [input.accountId, input.scopeId, input.holdUntil, input.generation],
      );
    }
    if (input.reauthorize) {
      await client.query("UPDATE scope_accounts SET connection_status = 'REAUTH_REQUIRED' WHERE id = $1 AND scope_id = $2 AND connection_status = 'ACTIVE' AND generation = $3", [input.accountId, input.scopeId, input.generation]);
    }
  });
}

/** Finishes a run that needed no outbound call (nothing was due). */
export async function finishIdleRun(pool: pg.Pool, input: { scopeId: string; runId: string; now: Date; reason: string }): Promise<void> {
  await pool.query(
    "UPDATE collection_runs SET state = 'SUCCEEDED', finished_at = $3, result_counts = $4::jsonb WHERE id = $1 AND scope_id = $2 AND state = 'RUNNING'",
    [input.runId, input.scopeId, input.now, JSON.stringify({ idle: input.reason })],
  );
}

export interface DuePostCandidate {
  id: string;
  externalPostId: string;
  publishedAt: Date | null;
  lastObservedAt: Date | null;
}

/**
 * Bounded candidates for polling: active posts with a provider id, not older than the account's cutoff, inside the age bound, with their last official
 * observation. The least recently observed come first, so the bound never starves older posts.
 */
export async function listPollCandidates(pool: pg.Pool | pg.PoolClient, input: { scopeId: string; accountId: string; now: Date; maxPostAgeMs: number; limit?: number }): Promise<DuePostCandidate[]> {
  const rows = await pool.query<{ id: string; external_post_id: string; published_at: Date | null; last_observed_at: Date | null }>(
    `SELECT posts.id, posts.external_post_id, posts.published_at,
            (SELECT max(observed_at) FROM post_snapshots
             WHERE post_snapshots.post_id = posts.id AND post_snapshots.source_kind = 'OFFICIAL_API') AS last_observed_at
     FROM posts
     WHERE posts.scope_id = $1 AND posts.account_id = $2 AND posts.deletion_state = 'ACTIVE' AND posts.external_post_id IS NOT NULL
       AND posts.published_at IS NOT NULL AND posts.published_at >= $3 AND posts.published_at <= $4
       AND posts.published_at >= (SELECT eligible_posts_since FROM scope_accounts WHERE scope_accounts.id = posts.account_id)
     ORDER BY last_observed_at ASC NULLS FIRST, posts.published_at DESC, posts.id
     LIMIT $5`,
    [input.scopeId, input.accountId, new Date(input.now.getTime() - input.maxPostAgeMs), input.now, input.limit ?? 1000],
  );
  return rows.rows.map((row) => ({ id: row.id, externalPostId: row.external_post_id, publishedAt: row.published_at, lastObservedAt: row.last_observed_at }));
}

function officialKey(scopeId: string, accountId: string, providerKey: string): string {
  return createHash("sha256").update(JSON.stringify(["official", scopeId, accountId, providerKey])).digest("hex");
}

function snapshotQuality(metrics: MetricDraft[]): "EXACT" | "APPROXIMATE" {
  return metrics.some((metric) => metric.availability === "PRESENT" && metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT";
}

export interface CollectedPost {
  externalPostId: string;
  observationKey: string;
  metrics: MetricDraft[];
}

export interface PostMetricsCommit {
  observedAt: Date;
  collectedAt: Date;
  sourceVersion: string;
  requestedFields: string[];
  windowExpiredFields: string[];
  posts: Array<CollectedPost | { externalPostId: string; error: "NOT_FOUND" | "FETCH_ERROR" }>;
}

export interface PostMetricsResult {
  stored: number;
  replayed: number;
  failed: number;
  deleted: number;
  invalid: number;
  windowExpired: number;
  partial: boolean;
}

/**
 * Appends post snapshots with the real observation time and finishes the run in one transaction. A field the
 * provider did not return is NOT_RETURNED, an age-expired private field is WINDOW_EXPIRED, a failed post is
 * counted and gets no snapshot. A partial response is a successful run marked PARTIAL, never a zero.
 */
export async function commitPostMetrics(pool: pg.Pool, input: CollectionTarget & { runId: string; commit: PostMetricsCommit }): Promise<PostMetricsResult> {
  const { commit } = input;
  assertObservationTime({ observedAt: commit.observedAt, collectedAt: commit.collectedAt });
  return withTransaction(pool, async (client) => {
    const target = await fenceTarget(client, input, "FOR UPDATE");
    const run = await client.query<{ state: string; result_counts: PostMetricsResult }>("SELECT state, result_counts FROM collection_runs WHERE id = $1 AND scope_id = $2 AND account_id = $3 FOR UPDATE", [input.runId, input.scopeId, input.accountId]);
    if (!run.rows[0]) throw new ContractError("NOT_FOUND");
    if (run.rows[0].state === "SUCCEEDED") return run.rows[0].result_counts;
    const result: PostMetricsResult = { stored: 0, replayed: 0, failed: 0, deleted: 0, invalid: 0, windowExpired: 0, partial: false };
    for (const item of commit.posts) {
      const post = await client.query<{ id: string; published_at: Date | null; deletion_state: string }>(
        "SELECT id, published_at, deletion_state FROM posts WHERE account_id = $1 AND scope_id = $2 AND external_post_id = $3 FOR UPDATE",
        [input.accountId, input.scopeId, item.externalPostId],
      );
      const stored = post.rows[0];
      // The provider returned a post this account does not own here: ignore it rather than attribute it.
      if (!stored) { result.invalid += 1; result.partial = true; continue; }
      if ("error" in item) {
        result.failed += 1;
        result.partial = true;
        if (item.error === "NOT_FOUND" && stored.deletion_state === "ACTIVE") {
          await client.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1", [stored.id]);
          result.deleted += 1;
        }
        continue;
      }
      if (stored.deletion_state !== "ACTIVE") { result.invalid += 1; continue; }
      if (stored.published_at && commit.observedAt.getTime() < stored.published_at.getTime()) { result.invalid += 1; result.partial = true; continue; }
      const provided = new Map(item.metrics.map((metric) => [metric.name, metric]));
      const drafts: MetricDraft[] = [];
      let unexpected = false;
      for (const name of provided.keys()) if (!commit.requestedFields.includes(name)) unexpected = true;
      for (const name of commit.requestedFields) drafts.push(provided.get(name) ?? { name, availability: "NOT_RETURNED", quality: "EXACT", value: null });
      for (const name of commit.windowExpiredFields) drafts.push({ name, availability: "WINDOW_EXPIRED", quality: "EXACT", value: null });
      let metrics: ReturnType<typeof metricColumns>;
      try {
        if (unexpected || !item.observationKey) throw new SchemaError();
        metrics = metricColumns(drafts, "official", "post");
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        result.invalid += 1;
        result.partial = true;
        continue;
      }
      // A post returned with none of the requested fields is not an observation: no snapshot, no freshness.
      if (commit.requestedFields.every((name) => provided.get(name)?.availability !== "PRESENT")) { result.failed += 1; result.partial = true; continue; }
      if (drafts.some((draft) => draft.availability === "FETCH_ERROR" || draft.quality === "INVALID")) result.partial = true;
      if (commit.windowExpiredFields.length > 0) result.windowExpired += 1;
      const observationKey = officialKey(input.scopeId, input.accountId, item.observationKey);
      const inserted = await client.query(
        `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, impressions, likes, replies, reposts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', $10, 'observation-manual-stub-v1', $11, $12::jsonb, $13, $14, $15, $16)
         ON CONFLICT (observation_key) DO NOTHING`,
        [randomUUID(), input.scopeId, input.accountId, stored.id, target.bindingId, input.runId, observationKey, commit.observedAt, commit.collectedAt, commit.sourceVersion,
          snapshotQuality(drafts), JSON.stringify(metrics.metadata), metrics.columns.impressions ?? null, metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null],
      );
      if (inserted.rowCount === 1) { result.stored += 1; continue; }
      // A replayed key is a no-op only when it describes the same observation.
      const prior = await client.query<{ post_id: string; observed_at: Date; metric_metadata: unknown }>(
        "SELECT post_id, observed_at, metric_metadata FROM post_snapshots WHERE observation_key = $1 AND scope_id = $2 AND account_id = $3",
        [observationKey, input.scopeId, input.accountId],
      );
      const same = prior.rows[0];
      if (!same || same.post_id !== stored.id || same.observed_at.getTime() !== commit.observedAt.getTime() || !isDeepStrictEqual(same.metric_metadata, JSON.parse(JSON.stringify(metrics.metadata)))) {
        throw new ContractError("CONFLICT");
      }
      result.replayed += 1;
    }
    await client.query(
      `UPDATE collection_runs SET state = 'SUCCEEDED', finished_at = $2, failure_reason = $3, result_counts = $4::jsonb, checkpoints = checkpoints - 'captured'
       WHERE id = $1`,
      [input.runId, commit.collectedAt, result.partial ? "PARTIAL" : null, JSON.stringify(result)],
    );
    await client.query("UPDATE scope_accounts SET tracking_started_at = COALESCE(tracking_started_at, $3) WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId, commit.observedAt]);
    return result;
  });
}

/** Appends a follower/account snapshot. Account snapshots are separate from post snapshots. */
export async function commitAccountMetrics(
  pool: pg.Pool,
  input: CollectionTarget & { runId: string; observedAt: Date; collectedAt: Date; sourceVersion: string; observationKey: string; metrics: MetricDraft[]; requestedFields: string[] },
): Promise<{ stored: boolean; partial: boolean }> {
  assertObservationTime({ observedAt: input.observedAt, collectedAt: input.collectedAt });
  return withTransaction(pool, async (client) => {
    const target = await fenceTarget(client, input, "FOR UPDATE");
    const run = await client.query<{ state: string; result_counts: { stored: boolean; partial: boolean } }>("SELECT state, result_counts FROM collection_runs WHERE id = $1 AND scope_id = $2 AND account_id = $3 FOR UPDATE", [input.runId, input.scopeId, input.accountId]);
    if (!run.rows[0]) throw new ContractError("NOT_FOUND");
    if (run.rows[0].state === "SUCCEEDED") return run.rows[0].result_counts;
    const provided = new Map(input.metrics.map((metric) => [metric.name, metric]));
    const drafts = input.requestedFields.map((name): MetricDraft => provided.get(name) ?? { name, availability: "NOT_RETURNED", quality: "EXACT", value: null });
    if ([...provided.keys()].some((name) => !input.requestedFields.includes(name)) || !input.observationKey) throw new ContractError("VALIDATION_ERROR");
    let metrics: ReturnType<typeof metricColumns>;
    try {
      metrics = metricColumns(drafts, "official", "account");
    } catch (error) {
      if (error instanceof SchemaError) throw new ContractError("VALIDATION_ERROR");
      throw error;
    }
    const partial = drafts.some((draft) => draft.availability !== "PRESENT" || draft.quality === "INVALID");
    const observationKey = officialKey(input.scopeId, input.accountId, `account:${input.observationKey}`);
    const inserted = await client.query(
      `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers, following, total_posts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', $9, 'observation-manual-stub-v1', $10, $11::jsonb, $12, $13, $14)
       ON CONFLICT (observation_key) DO NOTHING`,
      [randomUUID(), input.scopeId, input.accountId, target.bindingId, input.runId, observationKey, input.observedAt, input.collectedAt, input.sourceVersion,
        snapshotQuality(drafts), JSON.stringify(metrics.metadata), metrics.columns.followers ?? null, metrics.columns.following ?? null, metrics.columns.total_posts ?? null],
    );
    if (inserted.rowCount !== 1) {
      const prior = await client.query<{ observed_at: Date; metric_metadata: unknown }>("SELECT observed_at, metric_metadata FROM account_snapshots WHERE observation_key = $1 AND account_id = $2", [observationKey, input.accountId]);
      if (!prior.rows[0] || prior.rows[0].observed_at.getTime() !== input.observedAt.getTime() || !isDeepStrictEqual(prior.rows[0].metric_metadata, JSON.parse(JSON.stringify(metrics.metadata)))) throw new ContractError("CONFLICT");
    }
    const result = { stored: inserted.rowCount === 1, partial };
    await client.query(
      "UPDATE collection_runs SET state = 'SUCCEEDED', finished_at = $2, failure_reason = $3, result_counts = $4::jsonb, checkpoints = checkpoints - 'captured' WHERE id = $1",
      [input.runId, input.collectedAt, partial ? "PARTIAL" : null, JSON.stringify(result)],
    );
    return result;
  });
}

/**
 * Finishes a discovery operation run after its page committed through commitDiscoveryPage. A pass that has
 * more pages is due again at once (one bounded page per job); a finished pass waits for the discovery cadence.
 */
export async function finishDiscoveryRun(pool: pg.Pool, input: { scopeId: string; accountId: string; runId: string; now: Date; counts: Record<string, unknown>; nextRunAt: Date }): Promise<void> {
  await withTransaction(pool, async (client) => {
    await client.query(
      "UPDATE collection_runs SET state = 'SUCCEEDED', finished_at = $3, result_counts = $4::jsonb, checkpoints = checkpoints - 'captured' WHERE id = $1 AND scope_id = $2",
      [input.runId, input.scopeId, input.now, JSON.stringify(input.counts)],
    );
    await client.query(
      "UPDATE collection_schedules SET next_run_at = $3, updated_at = $4 WHERE account_id = $1 AND scope_id = $2 AND purpose = 'DISCOVERY'",
      [input.accountId, input.scopeId, input.nextRunAt, input.now],
    );
  });
}

export interface PurposeHealth {
  purpose: CollectionPurpose;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastOutcome: "SUCCEEDED" | "PARTIAL" | "FAILED" | "RUNNING" | null;
  lastFailureReason: string | null;
  nextRunAt: string | null;
  /** Why the scheduler last passed over this purpose (for example BUDGET_PAUSED_LIMITS); null when it was planned. */
  lastPlanOutcome: string | null;
  inFlight: boolean;
}

export interface AccountCollectionStatus {
  accountId: string;
  displayHandle: string | null;
  connectionStatus: string;
  /** Adapter of the current official binding; null when nothing is connected. */
  adapterVersion: string | null;
  heldUntil: string | null;
  lastPostObservationAt: string | null;
  lastFollowerObservationAt: string | null;
  purposes: PurposeHealth[];
}

/**
 * Collection health for every account in a scope. Attempt freshness and success freshness are separate:
 * a recent failed attempt never makes stale data look fresh.
 */
export async function collectionStatus(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<AccountCollectionStatus[]> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const accounts = await client.query<{ id: string; display_handle: string | null; connection_status: string; collection_not_before: Date | null; adapter_version: string | null; last_post: Date | null; last_follower: Date | null }>(
      `SELECT id, display_handle, connection_status, collection_not_before,
              (SELECT adapter_version FROM collector_bindings WHERE collector_bindings.account_id = scope_accounts.id AND collector_bindings.scope_id = scope_accounts.scope_id
                 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL ORDER BY created_at DESC LIMIT 1) AS adapter_version,
              (SELECT max(observed_at) FROM post_snapshots WHERE post_snapshots.account_id = scope_accounts.id AND post_snapshots.source_kind = 'OFFICIAL_API') AS last_post,
              (SELECT max(observed_at) FROM account_snapshots WHERE account_snapshots.account_id = scope_accounts.id AND account_snapshots.source_kind = 'OFFICIAL_API') AS last_follower
       FROM scope_accounts WHERE scope_id = $1 ORDER BY created_at, id LIMIT 200`,
      [input.scopeId],
    );
    // Per account and purpose: the latest run (index-backed) and the latest run that stored data.
    // Idle runs (nothing was due) are not successes: they observed nothing.
    const runs = await client.query<{ account_id: string; purpose: CollectionPurpose; last_attempt: Date | null; last_success: Date | null; state: string | null; failure_reason: string | null }>(
      `SELECT accounts.id AS account_id, purposes.purpose, latest.started_at AS last_attempt, success.finished_at AS last_success,
              latest.state::text AS state, latest.failure_reason
       FROM scope_accounts accounts
       CROSS JOIN unnest(ARRAY['DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS']) AS purposes(purpose)
       LEFT JOIN LATERAL (
         SELECT started_at, state, failure_reason FROM collection_runs
         WHERE account_id = accounts.id AND purpose = purposes.purpose AND NOT (result_counts ? 'idle')
         ORDER BY started_at DESC NULLS LAST, id DESC LIMIT 1
       ) latest ON true
       LEFT JOIN LATERAL (
         SELECT finished_at FROM collection_runs
         WHERE account_id = accounts.id AND purpose = purposes.purpose AND state = 'SUCCEEDED' AND NOT (result_counts ? 'idle')
         ORDER BY finished_at DESC NULLS LAST, id DESC LIMIT 1
       ) success ON true
       WHERE accounts.scope_id = $1`,
      [input.scopeId],
    );
    const schedules = await client.query<{ account_id: string; purpose: CollectionPurpose; next_run_at: Date; last_outcome: string | null }>(
      "SELECT account_id, purpose, next_run_at, last_outcome FROM collection_schedules WHERE scope_id = $1",
      [input.scopeId],
    );
    const flying = await client.query<{ coalesce_key: string }>(
      "SELECT coalesce_key FROM application_jobs WHERE scope_id = $1 AND coalesce_key IS NOT NULL AND state IN ('PENDING', 'RUNNING')",
      [input.scopeId],
    );
    const inFlight = new Set(flying.rows.map((row) => row.coalesce_key));
    return accounts.rows.map((account) => ({
      accountId: account.id,
      displayHandle: account.display_handle,
      connectionStatus: account.connection_status,
      adapterVersion: account.adapter_version,
      heldUntil: account.collection_not_before?.toISOString() ?? null,
      lastPostObservationAt: account.last_post?.toISOString() ?? null,
      lastFollowerObservationAt: account.last_follower?.toISOString() ?? null,
      purposes: (["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS"] as const).map((purpose) => {
        const run = runs.rows.find((row) => row.account_id === account.id && row.purpose === purpose);
        const schedule = schedules.rows.find((row) => row.account_id === account.id && row.purpose === purpose);
        const outcome = !run?.state ? null : run.state === "SUCCEEDED" ? (run.failure_reason === "PARTIAL" ? "PARTIAL" : "SUCCEEDED") : run.state === "FAILED" ? "FAILED" : "RUNNING";
        return {
          purpose,
          lastAttemptAt: run?.last_attempt?.toISOString() ?? null,
          lastSuccessAt: run?.last_success?.toISOString() ?? null,
          lastOutcome: outcome,
          lastFailureReason: run?.state === "FAILED" ? run.failure_reason : null,
          nextRunAt: schedule?.next_run_at.toISOString() ?? null,
          lastPlanOutcome: schedule?.last_outcome ?? null,
          inFlight: inFlight.has(`collect:${account.id}:${purpose}`),
        } satisfies PurposeHealth;
      }),
    }));
  });
}
