import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { admitCollectionAttempt, createWorkspace, reconcileReservation } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_budgets";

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
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 6 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  return pool;
}

async function user(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

async function account(pool: pg.Pool, scopeId: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')",
    [id, scopeId],
  );
  return id;
}

test("collection admission reserves once, blocks paid calls, and reconciles without a double release", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner");
  const member = await user(pool, "member");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Alpha" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  const accountId = await account(pool, scopeId);
  await pool.query(
    `INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, ai_request_limit, ai_token_limit, effective_version)
     VALUES ($1, '[]', '15 minutes', 10, 0, 0, 1)`,
    [randomUUID()],
  );
  await assert.rejects(
    () => admitCollectionAttempt(pool, { actorUserId: member, scopeId, accountId, requestIdentity: "paid", estimatedUsage: 1n, paid: true, paidCollectionEnabled: false }),
    (error: unknown) => error instanceof ContractError && error.code === "BUDGET_EXHAUSTED",
  );
  const empty = await pool.query("SELECT count(*)::int AS count FROM budget_reservations");
  assert.equal(empty.rows[0].count, 0);
  const first = await admitCollectionAttempt(pool, { actorUserId: member, scopeId, accountId, requestIdentity: "refresh-1", estimatedUsage: 1n, paid: false, paidCollectionEnabled: false });
  const second = await admitCollectionAttempt(pool, { actorUserId: member, scopeId, accountId, requestIdentity: "refresh-1", estimatedUsage: 1n, paid: false, paidCollectionEnabled: false });
  assert.equal(second.coalesced, true);
  assert.equal(second.reservationId, first.reservationId);
  assert.equal(first.dispatched, false);
  for (const change of [{ actorUserId: owner }, { estimatedUsage: 5n }, { accountId: await account(pool, scopeId) }]) {
    await assert.rejects(() => admitCollectionAttempt(pool, { actorUserId: member, scopeId, accountId, requestIdentity: "refresh-1", estimatedUsage: 1n, paid: false, paidCollectionEnabled: false, ...change }), (error: unknown) => error instanceof ContractError && error.code === "CONFLICT");
  }

  const stored = await pool.query("SELECT reserved_quantity::text AS quantity, estimate_version FROM budget_reservations WHERE id = $1", [first.reservationId]);
  assert.equal(stored.rows[0].quantity, "1");
  await assert.rejects(
    () => admitCollectionAttempt(pool, { actorUserId: owner, scopeId, accountId, requestIdentity: "other", estimatedUsage: 1n, paid: false, paidCollectionEnabled: false, now: new Date() }),
    (error: unknown) => error instanceof ContractError && error.code === "COOLDOWN_ACTIVE",
  );
  const uncertain = await reconcileReservation(pool, { reservationId: first.reservationId, outcome: "UNCERTAIN", evidenceSource: "ESTIMATE" });
  assert.equal(uncertain.state, "UNCERTAIN");
  const confirmed = await reconcileReservation(pool, { reservationId: first.reservationId, outcome: "SUCCEEDED", observedUsage: 1n, evidenceSource: "PROVIDER" });
  assert.equal(confirmed.state, "CONFIRMED");
  const ledger = await pool.query("SELECT estimated_usage::text AS estimated, observed_usage::text AS observed, evidence_source FROM usage_ledger_entries");
  assert.equal(ledger.rows[0].estimated, "1");
  assert.equal(ledger.rows[0].observed, "1");
  assert.equal(ledger.rows[0].evidence_source, "PROVIDER");
  await assert.rejects(
    () => reconcileReservation(pool, { reservationId: first.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE" }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  await pool.query("UPDATE usage_policies SET refresh_request_limit = 0 WHERE scope_id IS NULL");
  await assert.rejects(
    () => admitCollectionAttempt(pool, { actorUserId: member, scopeId, accountId, requestIdentity: "after-zero", estimatedUsage: 1n, paid: false, paidCollectionEnabled: false, now: new Date(Date.now() + 60 * 60 * 1000) }),
    (error: unknown) => error instanceof ContractError && error.code === "BUDGET_EXHAUSTED",
  );
  await pool.end();
});
