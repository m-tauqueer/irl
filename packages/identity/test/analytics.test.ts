import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { assertAnalyticsRange, createWorkspace, listScopePosts, loadPostAnalytics, readAnalysisReport, saveAnalysisReport } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_analytics";

test("saved analytics keep the original cutoff after a later observation arrives", async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  const owner = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'analytics', 'analytics@example.com', 'example.com')", [owner]);
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Facts" })).scopeId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: owner, name: "Other" })).scopeId;
  const accountId = randomUUID();
  const postId = randomUUID();
  const bindingId = randomUUID();
  await pool.query("INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')", [accountId, scopeId]);
  await pool.query("INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'post', '2026-10-07T10:00:00.000Z', 'MANUAL')", [postId, scopeId, accountId]);
  await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'MANUAL', 'manual-1', 'manual-1', 'ACTIVE')", [bindingId, scopeId, accountId]);
  const snapshot = async (id: string, observed: string, likes: number) => {
    const runId = randomUUID();
    await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'MANUAL', $4, 1, 'SUCCEEDED', $5)", [runId, scopeId, accountId, id, observed]);
    await pool.query(
      `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
       VALUES ($1, $2, $3, $4, $5, $6, $9, $7, $7, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', 'EXACT', '{"likes":{"availability":"PRESENT","quality":"EXACT","value":"${likes}"}}', $8)`,
      [id, scopeId, accountId, postId, bindingId, runId, observed, likes, `key-${id}`],
    );
  };
  await snapshot(randomUUID(), "2026-10-07T10:30:00.000Z", 100);
  await snapshot(randomUUID(), "2026-10-07T13:00:00.000Z", 250);
  const asOf = new Date("2026-10-07T13:00:00.000Z");
  const facts = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf });
  assert.equal(facts.velocityPerHour, 60);
  assert.equal(facts.engagementRate, null);
  assert.equal(facts.engagementRateStatus, "MISSING_COMPONENT");
  assert.equal(facts.score, null);
  assert.equal(facts.projection, null);
  const saved = await saveAnalysisReport(pool, { actorUserId: owner, scopeId, postId, asOf, knowledgeCutoffAt: asOf });
  await snapshot(randomUUID(), "2026-10-07T16:00:00.000Z", 999);
  const replay = await readAnalysisReport(pool, { actorUserId: owner, scopeId, reportId: saved.reportId }) as { velocityPerHour: number; knowledgeCutoffAt: string };
  assert.equal(replay.velocityPerHour, 60);
  assert.equal(replay.knowledgeCutoffAt, asOf.toISOString());
  const later = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId, asOf: new Date("2026-10-07T16:00:00.000Z"), knowledgeCutoffAt: new Date("2026-10-07T16:00:00.000Z") });
  assert.notEqual(later.velocityPerHour, 60);
  const listed = await listScopePosts(pool, { actorUserId: owner, scopeId });
  assert.deepEqual(listed.map((post) => post.postId), [postId]);
  assert.deepEqual(await listScopePosts(pool, { actorUserId: owner, scopeId: otherScope }), []);
  await assert.rejects(() => loadPostAnalytics(pool, { actorUserId: owner, scopeId: otherScope, postId, asOf, knowledgeCutoffAt: asOf }), (error: unknown) => error instanceof ContractError && error.code === "NOT_FOUND");
  assert.throws(() => assertAnalyticsRange(new Date("2020-01-01T00:00:00.000Z"), new Date("2026-01-01T00:00:00.000Z")), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
  await pool.end();
});
