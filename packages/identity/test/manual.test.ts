import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { addManualObservation, commitImport, createManualPost, createWorkspace, appendSnapshotCorrection, loadPostAnalytics, postSeries, previewImport } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_manual";

function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

test("manual observations keep real times and imports do not duplicate or cross scopes", async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) },
    stdio: "pipe",
  });
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 4 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  const owner = randomUUID();
  const member = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'owner', 'owner@example.com', 'example.com'), ($2, 'https://accounts.google.com', 'member', 'member@example.com', 'example.com')", [owner, member]);
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Alpha" })).scopeId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: owner, name: "Beta" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  const accountId = randomUUID();
  await pool.query("INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')", [accountId, scopeId]);
  await assert.rejects(
    () => createManualPost(pool, { actorUserId: member, scopeId, accountId, dedupKey: "nope" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await assert.rejects(
    () => createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "early", publishedAt: "2026-10-06T00:00:00.000Z" }),
    (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
  );
  const post = await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "local-1", publishedAt: "2026-10-07T09:00:00.000Z" });
  const likes = (value: string) => [{ name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value }];
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: post.postId, observedAt: "2026-10-07T10:00:00.000Z", collectedAt: "2026-10-07T10:00:01.000Z", observationKey: "obs-1000", metrics: likes("1") });
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, failure_reason, finished_at) VALUES ($1, $2, $3, 'COLLECT', 'failed-middle', 1, 'FAILED', 'TRANSIENT', '2026-10-07T11:00:00.000Z')", [randomUUID(), scopeId, accountId]);
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: post.postId, observedAt: "2026-10-07T12:30:00.000Z", collectedAt: "2026-10-07T12:30:01.000Z", observationKey: "obs-1230", metrics: likes("4") });
  const series = await postSeries(pool, { actorUserId: owner, scopeId, postId: post.postId });
  assert.deepEqual(series.map((point) => point.observedAt), ["2026-10-07T10:00:00.000Z", "2026-10-07T12:30:00.000Z"]);
  assert.deepEqual(series.map((point) => point.likes), ["1", "4"]);
  await assert.rejects(() => postSeries(pool, { actorUserId: owner, scopeId: otherScope, postId: post.postId }), (error: unknown) => error instanceof ContractError && error.code === "NOT_FOUND");
  const preview = previewImport([
    { externalKey: "row-1", observedAt: "2026-10-07T13:00:00.000Z", metrics: likes("5") },
    { externalKey: "row-1", observedAt: "2026-10-07T13:00:00.000Z", metrics: likes("5") },
    { externalKey: "bad", observedAt: "2026-10-07T13:00:00.000Z", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1.2" }] },
  ], "2026-10-07T00:00:00.000Z");
  assert.equal(preview.accepted.length, 1);
  assert.equal(preview.rejected.length, 2);
  const first = await commitImport(pool, { actorUserId: owner, scopeId, accountId, postId: post.postId, rows: preview.accepted });
  const replay = await commitImport(pool, { actorUserId: owner, scopeId, accountId, postId: post.postId, rows: preview.accepted });
  assert.equal(first.inserted, 1);
  assert.equal(replay.inserted, 0);
  const profiles = await pool.query("SELECT count(*)::int AS count FROM social_profiles");
  assert.equal(profiles.rows[0].count, 0);
  // An offset timestamp must be compared as an instant, not lexically.
  await assert.rejects(() => createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "offset-before", publishedAt: "2026-10-07T01:00:00+02:00" }), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
  const detailedPost = await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "details", publishedAt: "2026-10-07T09:00:00Z" });
  const detail = { actorUserId: owner, scopeId, accountId, postId: detailedPost.postId, observedAt: "2026-10-07T13:00:00Z", collectedAt: "2026-10-07T13:00:01Z", observationKey: "obs-1000", metrics: ["likes", "replies", "reposts", "impressions"].map((name, index) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value: String([10, 2, 3, 100][index]) })) };
  const detailSaved = await addManualObservation(pool, detail);
  assert.equal(detailSaved.created, true);
  assert.deepEqual(await addManualObservation(pool, detail), { snapshotId: detailSaved.snapshotId, created: false });
  await assert.rejects(() => addManualObservation(pool, { ...detail, observationKey: "before-publication", observedAt: "2026-10-07T08:00:00Z" }));
  const facts = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: detailedPost.postId, asOf: new Date("2026-10-07T14:00:00Z"), knowledgeCutoffAt: new Date("2026-10-07T14:00:00Z") });
  assert.equal(facts.coreEngagement, 15);
  assert.equal(facts.engagementRate, 0.15);
  const binding = await pool.query("SELECT binding_id FROM post_snapshots WHERE id = $1", [detailSaved.snapshotId]);
  await appendSnapshotCorrection(pool, { actorUserId: owner, scopeId, accountId, postId: detailedPost.postId, bindingId: binding.rows[0].binding_id, supersedesSnapshotId: detailSaved.snapshotId, observedAt: new Date(detail.observedAt), collectedAt: new Date("2026-10-07T15:00:00Z"), observationKey: "correct-detail", metrics: detail.metrics.map((metric) => ({ ...metric, value: metric.name === "likes" ? "20" : metric.value })) });
  const corrected = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: detailedPost.postId, asOf: new Date("2026-10-07T14:00:00Z"), knowledgeCutoffAt: new Date("2026-10-07T16:00:00Z") });
  assert.equal(corrected.value, "20");
  assert.equal(corrected.coreEngagement, 25);
  const historical = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: post.postId, asOf: new Date("2026-10-07T14:00:00Z"), knowledgeCutoffAt: new Date("2026-10-07T14:00:00Z") });
  assert.equal(historical.value, "4"); // Later imported 5 is not historical knowledge.
  await pool.end();
});
