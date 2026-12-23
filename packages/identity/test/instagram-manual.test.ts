import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { IMPORT_FORMAT, addManualObservation, appendSnapshotCorrection, createManualPost, createWorkspace, loadPostAnalytics, previewImportBatch } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_instagram_manual";
const NOW = new Date("2026-11-01T00:00:00.000Z");

function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(): Promise<pg.Pool> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) },
    stdio: "pipe",
  });
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 8 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  return pool;
}

async function user(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

async function manualAccount(pool: pg.Pool, scopeId: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'instagram', 'manual', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')",
    [id, scopeId],
  );
  return id;
}

function rejects(code: string) {
  return (error: unknown) => error instanceof ContractError && error.code === code;
}

const HEADER = "post_id,observed_at,observation_key,likes,replies,reposts,impressions";

test("Instagram takes comments but never impressions, by entry, import or correction, and gets no X engagement total", async () => {
  const pool = await recreate();
  try {
    const owner = await user(pool, "owner");
    const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Instagram" })).scopeId;
    const accountId = await manualAccount(pool, scopeId);
    const { postId } = await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "p1", publishedAt: "2026-10-10T09:00:00.000Z" });
    const count = (name: string, value: string) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value });
    const entry = { actorUserId: owner, scopeId, accountId, postId, observedAt: "2026-10-10T10:00:00.000Z", collectedAt: "2026-10-10T10:00:01.000Z", observationKey: "entry-0001" };
    await assert.rejects(() => addManualObservation(pool, { ...entry, metrics: [count("likes", "4"), count("impressions", "90")] }), rejects("VALIDATION_ERROR"));
    const metrics = [count("likes", "4"), count("replies", "0"), count("reposts", "1")];
    const saved = await addManualObservation(pool, { ...entry, metrics });
    const stored = await pool.query("SELECT binding_id, replies::text, impressions::text FROM post_snapshots WHERE id = $1", [saved.snapshotId]);
    assert.equal(stored.rows[0].replies, "0");
    assert.equal(stored.rows[0].impressions, null);

    const correction = { actorUserId: owner, scopeId, accountId, postId, bindingId: stored.rows[0].binding_id, supersedesSnapshotId: saved.snapshotId, observedAt: new Date(entry.observedAt), collectedAt: new Date("2026-10-10T11:00:00Z"), observationKey: "correct-0001" };
    await assert.rejects(() => appendSnapshotCorrection(pool, { ...correction, metrics: [...metrics, count("impressions", "90")] }), rejects("VALIDATION_ERROR"));

    const preview = await previewImportBatch(pool, { actorUserId: owner, scopeId, accountId, format: IMPORT_FORMAT, now: NOW, content: [HEADER, `${postId},2026-10-10T12:00:00Z,r1,5,1,,900`, `${postId},2026-10-10T13:00:00Z,r2,5,1,,`].join("\n") });
    assert.equal(preview.summary.additions, 1);
    assert.deepEqual(preview.summary.excluded.map((item) => [item.row, item.reason]), [[2, "UNSUPPORTED_METRIC"]]);

    const at = new Date("2026-10-10T14:00:00Z");
    const facts = await loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId, asOf: at, knowledgeCutoffAt: at });
    assert.equal(facts.coreEngagement, null);
    assert.equal(facts.engagementRate, null);
  } finally {
    await pool.end();
  }
});
