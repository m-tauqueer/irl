import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { REQUIRED_MIGRATIONS, claimReservation, createOperationId, databaseReady, dependencyReport, insertAuditEvent, listAuditEvents, withTransaction } from "../dist/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_tx";
const userId = "00000000-0000-4000-8000-000000000210";
const scopeId = "00000000-0000-4000-8000-000000000211";

function databaseUrl(name) {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(name) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
}

function migrate(name) {
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    { env: { ...process.env, DATABASE_URL: databaseUrl(name) }, stdio: "pipe" },
  );
}

test("readiness requires every migration used by the current API", async () => {
  await recreate("irl_not_ready");
  assert.deepEqual(await dependencyReport(databaseUrl("irl_not_ready")), { database: true, migration: false, queue: false });
  const directory = readdirSync(new URL("../prisma/migrations", import.meta.url)).filter((name) => /^\d{14}_/.test(name)).sort();
  assert.deepEqual([...REQUIRED_MIGRATIONS], directory);
  migrate("irl_not_ready");
  assert.equal(await databaseReady(databaseUrl("irl_not_ready")), true);
  const client = new pg.Client({ connectionString: databaseUrl("irl_not_ready") });
  try {
    await client.connect();
    await client.query("UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = '20261008110000_credential_grantor'");
    assert.equal(await databaseReady(databaseUrl("irl_not_ready")), false);
  } finally { await client.end(); }
});

test("transactions roll back, claims are exclusive, and pages stay bounded", async () => {
  await recreate(databaseName);
  migrate(databaseName);
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName) });
  await pool.query(
    "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'tx-user', 'tx@example.com', 'example.com')",
    [userId],
  );
  await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Transactions')", [scopeId]);

  await assert.rejects(
    withTransaction(pool, async (client) => {
      await insertAuditEvent(client, { scopeId, action: "rolled-back", targetIds: [], operationId: createOperationId() });
      throw new Error("fail");
    }),
  );
  const rolledBack = await pool.query("SELECT count(*)::int AS count FROM audit_events");
  assert.equal(rolledBack.rows[0].count, 0);

  const claimed = await Promise.all([
    withTransaction(pool, (client) =>
      claimReservation(client, { scopeId, requestIdentity: "same-request", allowanceType: "refresh", reservedQuantity: 1n }),
    ),
    withTransaction(pool, (client) =>
      claimReservation(client, { scopeId, requestIdentity: "same-request", allowanceType: "refresh", reservedQuantity: 1n }),
    ),
  ]);
  assert.equal(claimed.filter(Boolean).length, 1);
  // A provider reservation needs its account, allowance, purpose, operation and lease; only admission writes one.
  await assert.rejects(
    () => withTransaction(pool, (client) => claimReservation(client, { scopeId, requestIdentity: "bare-provider", allowanceType: "provider", reservedQuantity: 1n })),
    (error) => error.code === "23514",
  );

  const operationIds = [createOperationId(), createOperationId(), createOperationId()];
  for (const operationId of operationIds) {
    await withTransaction(pool, (client) => insertAuditEvent(client, { scopeId, action: "kept", targetIds: [operationId], operationId }));
  }
  const page = await withTransaction(pool, (client) => listAuditEvents(client, { scopeId, limit: 2 }));
  assert.equal(page.ids.length, 2);
  assert.ok(page.nextCursor);
  const rest = await withTransaction(pool, (client) => listAuditEvents(client, { scopeId, limit: 2, cursor: page.nextCursor }));
  assert.equal(rest.ids.length, 1);
  await assert.rejects(withTransaction(pool, (client) => listAuditEvents(client, { scopeId, limit: 101 })));
  await pool.end();
});
