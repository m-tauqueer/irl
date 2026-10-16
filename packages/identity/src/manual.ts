import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { assertObservationTime, metricColumns, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";

export interface ImportRow {
  externalKey: string;
  observedAt: string;
  metrics: MetricDraft[];
}

export function previewImport(rows: ImportRow[], cutoff: string): { accepted: ImportRow[]; rejected: Array<{ externalKey: string; reason: string }> } {
  const accepted: ImportRow[] = [];
  const rejected: Array<{ externalKey: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hash = createHash("sha256").update(JSON.stringify(row)).digest("hex");
    if (!row.externalKey || seen.has(row.externalKey) || !Number.isFinite(Date.parse(cutoff)) || Date.parse(row.observedAt) < Date.parse(cutoff)) {
      rejected.push({ externalKey: row.externalKey || "blank", reason: seen.has(row.externalKey) ? "duplicate" : "invalid" });
      continue;
    }
    try {
      metricColumns(row.metrics, "manual", "post");
      assertObservationTime({ observedAt: new Date(row.observedAt), collectedAt: new Date(row.observedAt) });
      seen.add(row.externalKey);
      accepted.push({ ...row, externalKey: `${row.externalKey}:${hash}` });
    } catch (error) {
      if (error instanceof SchemaError) rejected.push({ externalKey: row.externalKey, reason: "metric" });
      else throw error;
    }
  }
  return { accepted, rejected };
}

export async function createManualPost(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; dedupKey: string; publishedAt?: string | null },
): Promise<{ postId: string }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const account = await client.query<{ eligible_posts_since: Date }>(
      "SELECT eligible_posts_since FROM scope_accounts WHERE id = $1 AND scope_id = $2",
      [input.accountId, input.scopeId],
    );
    const cutoff = account.rows[0]?.eligible_posts_since;
    if (!cutoff) throw new ContractError("NOT_FOUND");
    if (input.publishedAt && (!Number.isFinite(Date.parse(input.publishedAt)) || Date.parse(input.publishedAt) < cutoff.getTime())) throw new ContractError("VALIDATION_ERROR");
    const postId = randomUUID();
    await client.query(
      `INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp(), 'MANUAL')`,
      [postId, input.scopeId, input.accountId, input.dedupKey, input.publishedAt ?? null],
    );
    return { postId };
  });
}

export async function addManualObservation(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; postId: string; observedAt: string; collectedAt: string; metrics: MetricDraft[]; observationKey: string; sourceKind?: "MANUAL" | "IMPORT" },
): Promise<{ snapshotId: string; created: boolean }> {
  const sourceKind = input.sourceKind ?? "MANUAL";
  if (sourceKind !== "MANUAL" && sourceKind !== "IMPORT") throw new ContractError("VALIDATION_ERROR");
  const metrics = metricColumns(input.metrics, "manual", "post");
  assertObservationTime({ observedAt: new Date(input.observedAt), collectedAt: new Date(input.collectedAt) });
  const snapshotId = randomUUID();
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    await client.query("SELECT id FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE", [input.accountId, input.scopeId]);
    const post = await client.query<{ published_at: Date | null }>("SELECT published_at FROM posts WHERE id = $1 AND account_id = $2 AND scope_id = $3 AND deletion_state = 'ACTIVE'", [input.postId, input.accountId, input.scopeId]);
    if (post.rowCount !== 1) throw new ContractError("NOT_FOUND");
    assertObservationTime({ publishedAt: post.rows[0]!.published_at, observedAt: new Date(input.observedAt), collectedAt: new Date(input.collectedAt) });
    const observationKey = createHash("sha256").update(JSON.stringify([input.scopeId, input.accountId, input.postId, input.observationKey])).digest("hex");
    const existing = await client.query<{ id: string; observed_at: Date; metric_metadata: unknown }>("SELECT id, observed_at, metric_metadata FROM post_snapshots WHERE observation_key IN ($1, $4) AND scope_id = $2 AND post_id = $3 AND trust = 'SELF_REPORTED'", [observationKey, input.scopeId, input.postId, input.observationKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].observed_at.getTime() !== Date.parse(input.observedAt) || !isDeepStrictEqual(existing.rows[0].metric_metadata, metrics.metadata)) throw new ContractError("CONFLICT");
      return { snapshotId: existing.rows[0].id, created: false };
    }
    let binding = await client.query<{ id: string }>(
      "SELECT id FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = $3 AND superseded_at IS NULL",
      [input.accountId, input.scopeId, sourceKind],
    );
    let bindingId = binding.rows[0]?.id;
    if (!bindingId) {
      bindingId = randomUUID();
      await client.query(
        `INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
         VALUES ($1, $2, $3, $4, 'manual-1', 'manual-1', 'ACTIVE')`,
        [bindingId, input.scopeId, input.accountId, sourceKind],
      );
    }
    const runId = randomUUID();
    const run = await client.query<{ id: string }>(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, finished_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $5, 1, 'SUCCEEDED', clock_timestamp())
       ON CONFLICT (scope_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [runId, input.scopeId, input.accountId, input.actorUserId, observationKey],
    );
    if (!run.rows[0]) throw new ContractError("CONFLICT");
    const inserted = await client.query(
      `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes, replies, reposts, impressions)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'LIFETIME',$16,'SELF_REPORTED','manual','observation-manual-stub-v1',$10,$11::jsonb,$12,$13,$14,$15)
       ON CONFLICT (observation_key) DO NOTHING
       RETURNING id`,
      [snapshotId, input.scopeId, input.accountId, input.postId, bindingId, runId, observationKey, input.observedAt, input.collectedAt, input.metrics.some((metric) => metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT", JSON.stringify(metrics.metadata), metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null, metrics.columns.impressions ?? null, sourceKind],
    );
    return { snapshotId, created: (inserted.rowCount ?? 0) === 1 };
  });
}

export async function commitImport(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; postId: string; rows: ImportRow[] },
): Promise<{ inserted: number }> {
  let inserted = 0;
  for (const row of input.rows) {
    const result = await addManualObservation(pool, {
      actorUserId: input.actorUserId,
      scopeId: input.scopeId,
      accountId: input.accountId,
      postId: input.postId,
      observedAt: row.observedAt,
      collectedAt: new Date().toISOString(),
      metrics: row.metrics,
      observationKey: row.externalKey,
      sourceKind: "IMPORT",
    });
    if (result.created) inserted += 1;
  }
  return { inserted };
}

export async function listScopePosts(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string },
): Promise<Array<{ postId: string; accountId: string; displayHandle: string | null; publishedAt: string | null; deletionState: string }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; account_id: string; display_handle: string | null; published_at: Date | null; deletion_state: string }>(
      `SELECT posts.id, posts.account_id, scope_accounts.display_handle, posts.published_at, posts.deletion_state
       FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id
       WHERE posts.scope_id = $1
       ORDER BY posts.published_at DESC NULLS LAST, posts.discovered_at DESC
       LIMIT 50`,
      [input.scopeId],
    );
    return rows.rows.map((row) => ({
      postId: row.id,
      accountId: row.account_id,
      displayHandle: row.display_handle,
      publishedAt: row.published_at?.toISOString() ?? null,
      deletionState: row.deletion_state,
    }));
  });
}

export async function postSeries(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string },
): Promise<Array<{ observedAt: string; likes: string | null; quality: string; availability: string | null; display: string | null }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const post = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2", [input.postId, input.scopeId]);
    if (post.rowCount !== 1) throw new ContractError("NOT_FOUND");
    const rows = await client.query<{ observed_at: Date; likes: string | null; quality: string; availability: string | null; display: string | null }>(
      `SELECT observed_at, likes::text, COALESCE(metric_metadata -> 'likes' ->> 'quality', quality::text) AS quality, metric_metadata -> 'likes' ->> 'availability' AS availability, metric_metadata -> 'likes' ->> 'display' AS display
       FROM post_snapshots WHERE post_id = $1 AND scope_id = $2
         AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = post_snapshots.id)
       ORDER BY observed_at, collected_at, id`,
      [input.postId, input.scopeId],
    );
    return rows.rows.map((row) => ({ observedAt: row.observed_at.toISOString(), likes: row.likes, quality: row.quality, availability: row.availability, display: row.display }));
  });
}
