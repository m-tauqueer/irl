import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { createWorkspace, exportScopeFacts, listScopeReports, liveReportTransport, requestPostReport, type ReportTransport } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_reports";

test("reports explain manual facts, refuse official facts, and stay inside one scope", async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  const owner = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'reports', 'reports@example.com', 'example.com')", [owner]);
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Reports" })).scopeId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: owner, name: "Elsewhere" })).scopeId;
  await pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, ai_request_limit, ai_token_limit, effective_version) VALUES ($1, '[]'::jsonb, '15 minutes', 2, 1000, 1)", [randomUUID()]);
  const accountId = randomUUID();
  const postId = randomUUID();
  const snapshotId = randomUUID();
  const bindingId = randomUUID();
  const runId = randomUUID();
  await pool.query("INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')", [accountId, scopeId]);
  await pool.query("INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'post', '2026-10-07T10:00:00.000Z', 'MANUAL')", [postId, scopeId, accountId]);
  await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'MANUAL', 'manual-1', 'manual-1', 'ACTIVE')", [bindingId, scopeId, accountId]);
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'MANUAL', 'run', 1, 'SUCCEEDED', '2026-10-07T13:00:00.000Z')", [runId, scopeId, accountId]);
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     VALUES ($1, $2, $3, $4, $5, $6, 'key', '2026-10-07T13:00:00.000Z', '2026-10-07T13:00:00.000Z', 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', 'EXACT', '{"likes":{"availability":"PRESENT","quality":"EXACT","value":"60"}}', 60)`,
    [snapshotId, scopeId, accountId, postId, bindingId, runId],
  );
  const asOf = new Date("2026-10-07T13:00:00.000Z");
  const document = { schemaVersion: "report-output-v1", title: "Likes", summary: "The stored count is 60.", observations: [{ text: "Likes reached 60.", evidenceIds: [`ev-${snapshotId}`] }], hypotheses: [], suggestions: [], limitations: ["This does not establish a cause."] };
  const transport: ReportTransport = { complete: async (request) => { assert.equal(JSON.stringify(request.body).includes("test-key"), false); return { sent: true, httpStatus: 200, body: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(document) }] }], usage: { input_tokens: 12, output_tokens: 8 } } }; } };
  await assert.rejects(() => requestPostReport(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf, aiEnabled: false, provider: "openai", model: "operator-model", transport }), (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE");
  const created = await requestPostReport(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf, aiEnabled: true, provider: "openai", model: "operator-model", apiKey: "test-key", transport });
  assert.equal(created.cached, false);
  const again = await requestPostReport(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf, aiEnabled: true, provider: "openai", model: "operator-model", apiKey: "test-key", transport });
  assert.equal(again.cached, true);
  assert.equal(again.reportId, created.reportId);
  const listed = await listScopeReports(pool, { actorUserId: owner, scopeId });
  assert.equal(listed[0]?.title, "Likes");
  assert.equal((await listScopeReports(pool, { actorUserId: owner, scopeId: otherScope })).length, 0);
  await pool.query("UPDATE post_snapshots SET source_kind = 'OFFICIAL_API', trust = 'API_VERIFIED' WHERE id = $1", [snapshotId]);
  await assert.rejects(() => requestPostReport(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf, aiEnabled: true, provider: "claude", model: "operator-model", transport }), (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE");
  const postTwo = randomUUID();
  const snapTwo = randomUUID();
  const runTwo = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'post-2', '2026-10-07T10:00:00.000Z', 'MANUAL')", [postTwo, scopeId, accountId]);
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'MANUAL', 'run-2', 1, 'SUCCEEDED', '2026-10-07T13:00:00.000Z')", [runTwo, scopeId, accountId]);
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     VALUES ($1, $2, $3, $4, $5, $6, 'key-2', '2026-10-07T13:00:00.000Z', '2026-10-07T13:00:00.000Z', 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', 'EXACT', '{"likes":{"availability":"PRESENT","quality":"EXACT","value":"60"}}', 60)`,
    [snapTwo, scopeId, accountId, postTwo, bindingId, runTwo],
  );
  let dispatched = 0;
  const timedOut: ReportTransport = { complete: async () => { dispatched++; await new Promise((resolve) => setTimeout(resolve, 100)); throw new Error("timeout"); } };
  const concurrent = await Promise.allSettled([0, 1].map(() => requestPostReport(pool, { actorUserId: owner, scopeId, postId: postTwo, asOf, knowledgeCutoffAt: asOf, aiEnabled: true, provider: "openai", model: "operator-model", transport: timedOut })));
  assert.equal(dispatched, 1);
  assert.equal(concurrent.every((result) => result.status === "rejected" && result.reason instanceof ContractError), true);
  const held = await pool.query("SELECT state FROM budget_reservations WHERE scope_id = $1 AND allowance_type = 'generate_ai' AND state = 'UNCERTAIN'", [scopeId]);
  assert.equal(held.rowCount, 1);
  const exported = await exportScopeFacts(pool, { actorUserId: owner, scopeId });
  assert.equal(exported.posts.some((post) => post.postId === postId), true);
  assert.equal(JSON.stringify(exported).includes("ciphertext"), false);
  assert.deepEqual(await exportScopeFacts(pool, { actorUserId: owner, scopeId: otherScope }), { posts: [], reports: [] });
  await pool.end();
});

 test("live report transport stays unavailable without monetary and token admission", () => {
  assert.throws(() => liveReportTransport(), (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE");
});
