import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { ANALYTICS_ALGORITHM, ANALYTICS_SCHEMA, authorizationHeaders, buildBundle, decodeProviderResult, prepareReportRequest, reportCacheKey, validateReport, type ProviderRaw, type ReportValidation } from "@ca/domain";
import { admitMeteredAction, authorize } from "./access.js";

export interface ReportTransport {
  complete(request: { url: string; headers: Record<string, string>; body: Record<string, unknown>; deadlineMs: number }): Promise<ProviderRaw>;
}

export function refusingReportTransport(): ReportTransport {
  return { complete: async () => ({ sent: false }) };
}

export function liveReportTransport(): ReportTransport {
  // Request-count admission is not permission to spend. Fail before reservation
  // until durable token, concurrency and versioned monetary ceilings exist.
  throw new ContractError("CAPABILITY_UNAVAILABLE");
}

async function setReservation(client: pg.PoolClient, scopeId: string, requestIdentity: string, state: "CONFIRMED" | "RELEASED" | "UNCERTAIN", accountId?: string): Promise<void> {
  const reservation = await client.query<{ id: string; reserved_quantity: string }>(
    "SELECT id, reserved_quantity::text FROM budget_reservations WHERE scope_id = $1 AND request_identity = $2 AND allowance_type = 'generate_ai' FOR UPDATE",
    [scopeId, requestIdentity],
  );
  const row = reservation.rows[0];
  if (!row) throw new ContractError("NOT_FOUND");
  const updated = await client.query("UPDATE budget_reservations SET state = $2, updated_at = clock_timestamp() WHERE id = $1 AND state = 'PENDING'", [row.id, state]);
  if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
  if (state === "CONFIRMED" && accountId) {
    await client.query(
      `INSERT INTO usage_ledger_entries (id, reservation_id, scope_id, account_id, estimated_usage, observed_usage, evidence_source, reconciliation)
       VALUES ($1, $2, $3, $4, $5, $5, 'PROVIDER', '{"outcome":"SUCCEEDED"}'::jsonb)`,
      [randomUUID(), row.id, scopeId, accountId, row.reserved_quantity],
    );
  }
}

export async function requestPostReport(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date; aiEnabled: boolean; provider?: "openai" | "claude"; model?: string; apiKey?: string; transport: ReportTransport },
): Promise<{ reportId: string; state: string; cached: boolean }> {
  if (!input.aiEnabled || !input.provider || !input.model) throw new ContractError("CAPABILITY_UNAVAILABLE");
  const loaded = await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "generate_ai");
    const post = await client.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2 AND deletion_state = 'ACTIVE'", [input.postId, input.scopeId]);
    if (!post.rows[0]) throw new ContractError("NOT_FOUND");
    const rows = await client.query<{ id: string; observed_at: Date; likes: string | null; trust: "SELF_REPORTED" | "API_VERIFIED"; source_kind: "MANUAL" | "IMPORT" | "OFFICIAL_API" }>(
      `SELECT id, observed_at, likes::text, trust, source_kind FROM post_snapshots
       WHERE post_id = $1 AND scope_id = $2 AND observed_at <= $3 AND collected_at <= $4
         AND quality = 'EXACT' AND likes IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = post_snapshots.id AND correction.observed_at <= $3 AND correction.collected_at <= $4)
       ORDER BY observed_at, collected_at, id`,
      [input.postId, input.scopeId, input.asOf, input.knowledgeCutoffAt],
    );
    return { accountId: post.rows[0].account_id, rows: rows.rows };
  });
  if (loaded.rows.length === 0) throw new ContractError("CAPABILITY_UNAVAILABLE");
  const bundle = buildBundle({
    scopeId: input.scopeId,
    subjectId: input.postId,
    asOf: input.asOf.toISOString(),
    knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
    analyticsVersion: ANALYTICS_ALGORITHM,
    facts: loaded.rows.map((row) => ({ scopeId: input.scopeId, snapshotId: row.id, trust: row.trust, sourceKind: row.source_kind, derivedFromApi: row.source_kind === "OFFICIAL_API" || row.trust === "API_VERIFIED", metric: "likes", value: row.likes, observedAt: row.observed_at.toISOString() })),
  });
  if (!bundle.ok) throw new ContractError("CAPABILITY_UNAVAILABLE");
  const cacheKey = reportCacheKey({ scopeId: input.scopeId, subjectId: input.postId, asOf: bundle.bundle.asOf, knowledgeCutoffAt: bundle.bundle.knowledgeCutoffAt, evidenceIds: bundle.bundle.facts.map((fact) => fact.evidenceId), analyticsVersion: ANALYTICS_ALGORITHM, provider: input.provider, model: input.model });
  const cached = await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const row = await client.query<{ id: string }>("SELECT id FROM analysis_reports WHERE scope_id = $1 AND subject_id = $2 AND input_hash = $3 AND state = 'READY'", [input.scopeId, input.postId, cacheKey]);
    return row.rows[0]?.id;
  });
  if (cached) return { reportId: cached, state: "READY", cached: true };
  const requestIdentity = await withTransaction(pool, async (client) => {
    const rows = await client.query<{ state: string }>("SELECT state FROM budget_reservations WHERE scope_id = $1 AND (request_identity = $2 OR request_identity LIKE $2 || ':%')", [input.scopeId, cacheKey]);
    if (rows.rows.some((row) => row.state === "PENDING")) throw new ContractError("CONFLICT");
    return rows.rows.length === 0 ? cacheKey : `${cacheKey}:${rows.rows.length + 1}`;
  });
  const admitted = await admitMeteredAction(pool, { userId: input.actorUserId, scopeId: input.scopeId, action: "generate_ai", requestIdentity });
  if (!admitted) throw new ContractError("CONFLICT");
  const prepared = prepareReportRequest(input.provider, input.model, bundle.bundle);
  let raw: ProviderRaw = { sent: false };
  try {
    raw = await input.transport.complete({ url: prepared.url, headers: authorizationHeaders(input.provider, input.apiKey ?? ""), body: prepared.body, deadlineMs: prepared.deadlineMs });
  } catch {
    // A thrown fetch can happen after the provider received the request.
    raw = { sent: true, uncertain: true };
  }
  const decoded = decodeProviderResult(input.provider, raw);
  let parsed: ReportValidation = { ok: false, reason: decoded.status === "refused" ? "REFUSED" : "MALFORMED" };
  if (decoded.uncertain || decoded.status !== "completed" || !decoded.outputText) parsed = { ok: false, reason: decoded.status === "refused" ? "REFUSED" : "TRUNCATED" };
  else {
    try { parsed = validateReport(JSON.parse(decoded.outputText), bundle.bundle); }
    catch { parsed = { ok: false, reason: "MALFORMED" }; }
  }
  const reportId = randomUUID();
  const outcome = await withTransaction(pool, async (client) => {
    try {
      await authorize(client, input.actorUserId, input.scopeId, "generate_ai");
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      await setReservation(client, input.scopeId, requestIdentity, decoded.sent ? "UNCERTAIN" : "RELEASED");
      return { ok: false as const, code: error.code };
    }
    const post = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2 AND deletion_state = 'ACTIVE'", [input.postId, input.scopeId]);
    const sent = decoded.sent;
    if ((post.rowCount ?? 0) !== 1 || !parsed.ok) {
      await setReservation(client, input.scopeId, requestIdentity, sent ? "UNCERTAIN" : "RELEASED");
      return { ok: false as const, code: (post.rowCount ?? 0) !== 1 ? "NOT_FOUND" as const : "VALIDATION_ERROR" as const };
    }
    await client.query(
      `INSERT INTO analysis_reports (id, scope_id, subject_type, subject_id, requested_by_user_id, facts_schema_version, algorithm_version, evidence_snapshot_ids, as_of, knowledge_cutoff_at, provider, model, template_version, input_hash, state, validated_output, usage)
       VALUES ($1, $2, 'post', $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, 'READY', $14::jsonb, $15::jsonb)`,
      [reportId, input.scopeId, input.postId, input.actorUserId, ANALYTICS_SCHEMA, ANALYTICS_ALGORITHM, JSON.stringify(bundle.bundle.facts.map((fact) => fact.evidenceId)), input.asOf, input.knowledgeCutoffAt, input.provider, input.model, bundle.bundle.promptVersion, cacheKey, JSON.stringify(parsed.report), JSON.stringify(decoded.usage)],
    );
    await setReservation(client, input.scopeId, requestIdentity, "CONFIRMED", loaded.accountId);
    return { ok: true as const, reportId, state: "READY" as const, cached: false as const };
  });
  if (!outcome.ok) throw new ContractError(outcome.code);
  return outcome;
}

export async function exportScopeFacts(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<{ posts: Array<{ postId: string; publishedAt: string | null; deletionState: string }>; reports: Array<{ reportId: string; state: string }> }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const posts = await client.query<{ id: string; published_at: Date | null; deletion_state: string }>("SELECT id, published_at, deletion_state FROM posts WHERE scope_id = $1 ORDER BY discovered_at", [input.scopeId]);
    const reports = await client.query<{ id: string; state: string }>("SELECT id, state FROM analysis_reports WHERE scope_id = $1 ORDER BY created_at", [input.scopeId]);
    return {
      posts: posts.rows.map((row) => ({ postId: row.id, publishedAt: row.published_at?.toISOString() ?? null, deletionState: row.deletion_state })),
      reports: reports.rows.map((row) => ({ reportId: row.id, state: row.state })),
    };
  });
}

export async function listScopeReports(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<Array<{ reportId: string; state: string; title: string | null; asOf: string; knowledgeCutoffAt: string; provider: string | null; model: string | null }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; state: string; validated_output: { title?: string } | null; as_of: Date; knowledge_cutoff_at: Date; provider: string | null; model: string | null }>(
      "SELECT id, state, validated_output, as_of, knowledge_cutoff_at, provider, model FROM analysis_reports WHERE scope_id = $1 ORDER BY created_at DESC LIMIT 20",
      [input.scopeId],
    );
    return rows.rows.map((row) => ({ reportId: row.id, state: row.state, title: row.validated_output?.title ?? null, asOf: row.as_of.toISOString(), knowledgeCutoffAt: row.knowledge_cutoff_at.toISOString(), provider: row.provider, model: row.model }));
  });
}
