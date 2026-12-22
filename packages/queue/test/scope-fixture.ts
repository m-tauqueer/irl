import { randomUUID } from "node:crypto";
import type pg from "pg";
import { fixtureReportRuntime, type ReportRuntime } from "@ca/domain";
import { addManualObservation, beginOAuthAttempt, commitImportBatch, createInvite, createManualPost, createManualStub, credentialKeyring, previewImportBatch, storeOfficialCredential, type CredentialKeyring } from "@ca/identity";
import { reportHandlers, requestReport, type QueueSender } from "../src/index.js";

export const FIXTURE_KEY = Buffer.alloc(32, 5).toString("base64");
export const fixtureKeyring = (): CredentialKeyring => credentialKeyring({ activeKeyId: "fixture-key", activeKey: FIXTURE_KEY, previousKeys: null });

/** Writes one true sentence about the first available likes fact, as a well-behaved model would. */
export const reportRuntime = (onCall: () => Promise<void> = async () => undefined): ReportRuntime => fixtureReportRuntime({
  provider: "claude", model: "fixture-model",
  respond: async (request) => {
    await onCall();
    const { facts } = JSON.parse((request.body as { messages: Array<{ content: string }> }).messages[0]!.content) as { facts: Array<{ evidenceId: string; status: string; metric: string }> };
    const evidenceIds = [facts.find((fact) => fact.status === "AVAILABLE" && fact.metric === "likes")!.evidenceId];
    const text = JSON.stringify({ summary: { text: "Likes were recorded for this subject.", evidenceIds }, observations: [{ text: "The latest reading is stored.", evidenceIds }], hypotheses: [], suggestions: [], limitations: ["The data does not show a cause."] });
    return { delivery: "ANSWERED", httpStatus: 200, requestId: "req_fixture", body: { type: "message", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 200 } } };
  },
});

export async function openLimits(pool: pg.Pool, input: { units?: number } = {}): Promise<{ allowanceId: string }> {
  await pool.query("INSERT INTO ai_rate_cards (id, provider, model, version, currency, input_micros_per_million_tokens, output_micros_per_million_tokens, valid_until) VALUES ($1, 'claude', 'fixture-model', 'card-1', 'USD', 5000000, 25000000, '2999-01-01T00:00:00Z')", [randomUUID()]);
  await pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version) VALUES ($1, '[]', '1 minutes', 100, $2, 100, 100000000, 10, 1000000000, 'card-1', 1)", [randomUUID(), input.units ?? 1000]);
  const allowanceId = randomUUID();
  await pool.query("INSERT INTO provider_allowances (id, provider, funding, total_units, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', 1000, 'fixture-pricing-1', 'OPERATOR')", [allowanceId]);
  return { allowanceId };
}

export interface FilledScope { scopeId: string; connected: string; connectedPost: string; manual: string; manualPost: string; reportRequestId: string; credentialId: string; binding: string }

/**
 * Puts at least one row into every table that belongs to a scope. Names, handles, ids and tokens carry `mark`, so a
 * search of the whole database can tell whether anything is left. `connector` grants the saved login.
 */
export async function fillScope(pool: pg.Pool, sender: QueueSender, input: { scopeId: string; owner: string; connector: string; mark: string; allowanceId: string; /** False for a Personal scope, which has no invitations and gets no limit unless `limit` is set. */ workspace?: boolean; limit?: boolean }): Promise<FilledScope> {
  const { scopeId, owner, connector, mark } = input;
  const published = "2026-12-01T08:00:00.000Z", metrics = { likes: { availability: "PRESENT", quality: "EXACT", value: "7" } };
  const connected = randomUUID(), profile = randomUUID(), connectedPost = randomUUID(), run = randomUUID(), attempt = randomUUID(), reservation = randomUUID();
  await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x', $2, 'user', now())", [profile, `${mark}-profile`]);
  await pool.query("INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, display_name, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, $3, 'x', $4, $4, 'VERIFIED', 'ACTIVE', '2026-01-01T00:00:00Z')", [connected, scopeId, profile, `${mark}-connected`]);
  const { credentialId, bindingId: binding } = await storeOfficialCredential(pool, { actorUserId: connector, scopeId, accountId: connected, accessToken: `${mark}-access`, refreshToken: `${mark}-refresh`, keyring: fixtureKeyring(), capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" });
  await pool.query("INSERT INTO credential_refresh_attempts (id, credential_id, account_id, scope_id, credential_version, account_generation, lease_owner, lease_epoch, dispatched_at, outcome, recovery_state) VALUES ($1, $2, $3, $4, 1, 1, 'worker', 1, now(), 'SUCCEEDED', 'DONE')", [randomUUID(), credentialId, connected, scopeId]);
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, canonical_url, published_at, discovered_at, metadata_source, content_metadata) VALUES ($1, $2, $3, $4, $5, $6, $6, 'OFFICIAL_API', $7::jsonb)", [connectedPost, scopeId, connected, `${mark}-post`, `https://example.com/${mark}`, published, JSON.stringify({ text: `${mark} words` })]);
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at, started_at, purpose, checkpoints) VALUES ($1, $2, $3, 'SCHEDULED', $1::uuid::text, 1, 'SUCCEEDED', now(), now(), 'POST_METRICS', $4::jsonb)", [run, scopeId, connected, JSON.stringify({ captured: { note: mark } })]);
  await pool.query("INSERT INTO request_attempts (id, run_id, scope_id, account_id, endpoint_family, attempt_identity, dispatched_at, outcome, resource_estimate, reconciliation_state) VALUES ($1, $2, $3, $4, 'post_metrics', $1::uuid::text, now(), 'SUCCEEDED', '{}', 'CONFIRMED')", [attempt, run, scopeId, connected]);
  await pool.query(
    `INSERT INTO budget_reservations (id, request_identity, scope_id, account_id, allowance_type, reserved_quantity, state, estimate_version, provider_allowance_id, purpose, operation_id, attempt, pricing_version, capability_version, lease_until, dispatched_at, request_attempt_id, generation)
     VALUES ($1, $1::uuid::text, $2, $3, 'provider', 7, 'CONFIRMED', 1, $4, 'POST_METRICS', 'operation', 1, 'fixture-pricing-1', 'fixture-read-complete', now(), now(), $5, 1)`, [reservation, scopeId, connected, input.allowanceId, attempt]);
  await pool.query("INSERT INTO usage_ledger_entries (id, attempt_id, reservation_id, scope_id, account_id, estimated_usage, evidence_source, reconciliation) VALUES ($1, $2, $3, $4, $5, 7, 'ESTIMATE', '{}')", [randomUUID(), attempt, reservation, scopeId, connected]);
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now(), 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', 'fixture-1', 'observation-manual-stub-v1', 'EXACT', $8::jsonb, 7)`, [randomUUID(), scopeId, connected, connectedPost, binding, run, `${mark}-reading`, JSON.stringify(metrics)]);
  await pool.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
     VALUES ($1, $2, $3, $4, $5, $6, now(), now(), 'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', 'fixture-1', 'observation-manual-stub-v1', 'EXACT', $7::jsonb, 100)`, [randomUUID(), scopeId, connected, binding, run, `${mark}-followers`, JSON.stringify({ followers: { availability: "PRESENT", quality: "EXACT", value: "100" } })]);
  await pool.query("INSERT INTO collection_schedules (account_id, scope_id, purpose, next_run_at) VALUES ($1, $2, 'DISCOVERY', now() + interval '1 day')", [connected, scopeId]);
  await pool.query("INSERT INTO account_identity_evidence (id, scope_id, account_id, social_profile_id, collector_id, adapter_version, outcome, verified_posts, requested_by_user_id) VALUES ($1, $2, $3, $4, 'fixture', 'fixture-1', 'VERIFIED', $5::jsonb, $6)", [randomUUID(), scopeId, connected, profile, JSON.stringify([mark]), connector]);
  if (input.limit ?? input.workspace !== false) await pool.query("INSERT INTO usage_policies (id, scope_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, effective_version) VALUES ($1, $2, '[]', '1 minutes', 50, 500, 50, 100000000, 10, 1000000000, 1)", [randomUUID(), scopeId]);

  const { accountId: manual } = await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: `${mark}-manual` });
  const { postId: manualPost } = await createManualPost(pool, { actorUserId: owner, scopeId, accountId: manual, dedupKey: `${mark}-draft`, publishedAt: published });
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId: manual, postId: manualPost, observedAt: "2026-12-01T09:00:00.000Z", collectedAt: "2026-12-01T09:00:00.000Z", observationKey: `${mark}-one`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "10" }] });
  const file = { actorUserId: owner, scopeId, accountId: manual, format: "irl-import-csv-v1", content: `post_id,observed_at,observation_key,likes,replies,reposts,impressions\n${manualPost},2026-12-01T11:00:00Z,${mark}-row,30,,,\n` };
  const preview = await previewImportBatch(pool, file);
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: preview.importId, expectedAdditions: 1, acceptExcluded: false });
  await beginOAuthAttempt(pool, { actorUserId: owner, sessionId: randomUUID(), scopeId, provider: "x", intendedAccountId: manual, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey: FIXTURE_KEY });
  if (input.workspace !== false) await createInvite(pool, { actorUserId: owner, scopeId, email: `${mark}@example.com`, role: "MEMBER" });
  const runtime = reportRuntime();
  const { requestId } = await requestReport(pool, sender.boss, { actorUserId: owner, scopeId, subject: { type: "post", postId: manualPost }, requestIdentity: `${mark}-report`, runtime });
  const row = (await pool.query("SELECT * FROM report_requests WHERE id = $1", [requestId])).rows[0];
  await reportHandlers({ pool, runtime }).GENERATE_ANALYSIS!({ operationId: row.operation_id, scopeId, kind: "GENERATE_ANALYSIS", accountId: manual, runId: row.id, generation: row.account_generation, actorUserId: owner }, { retryCount: 0, retryLimit: 3, signal: new AbortController().signal });
  return { scopeId, connected, connectedPost, manual, manualPost, reportRequestId: requestId!, credentialId, binding };
}

/** Every table that names a scope, with the number of that scope's rows. Read from the catalog, so a new table counts. */
export async function rowsOfScope(pool: pg.Pool, scopeId: string): Promise<Record<string, number>> {
  const tables = await pool.query<{ name: string }>("SELECT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'scope_id' ORDER BY 1");
  const result: Record<string, number> = {};
  for (const { name } of tables.rows) result[name] = (await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM "${name}" WHERE scope_id = $1`, [scopeId])).rows[0]!.count;
  return result;
}

/** Tables, the queue's included, in which any column of any row contains one of these texts. */
export async function tablesHolding(pool: pg.Pool, texts: string[]): Promise<string[]> {
  const tables = await pool.query<{ schema: string; name: string }>("SELECT schemaname AS schema, tablename AS name FROM pg_tables WHERE schemaname IN ('public', 'pgboss') ORDER BY 1, 2");
  const found: string[] = [];
  for (const { schema, name } of tables.rows) {
    const hit = await pool.query(`SELECT 1 FROM "${schema}"."${name}" AS item WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS wanted WHERE position(wanted IN item::text) > 0) LIMIT 1`, [texts]);
    if (hit.rowCount) found.push(`${schema}.${name}`);
  }
  return found;
}
