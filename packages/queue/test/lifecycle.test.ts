import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import pg from "pg";
import { createOperationId } from "@ca/database";
import { enqueueCommand, parseJobCommand, startCommandWorker } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_queue";
const userId = "00000000-0000-4000-8000-000000000310";
const scopeId = "00000000-0000-4000-8000-000000000311";

function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(name: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
}

function migrate(name: string): void {
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    { env: { ...process.env, DATABASE_URL: databaseUrl(name) }, stdio: "pipe" },
  );
}

async function jobCount(database: string): Promise<number> {
  const client = new pg.Client({ connectionString: databaseUrl(database) });
  await client.connect();
  const result = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM application_jobs WHERE state = 'SUCCEEDED'");
  await client.end();
  return result.rows[0]?.count ?? 0;
}

async function waitFor(predicate: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("timed out");
}

test("two workers and a restarted worker apply one command once", async () => {
  await recreate(databaseName);
  migrate(databaseName);
  const url = databaseUrl(databaseName);
  const pool = new pg.Pool({ connectionString: url });
  await pool.query(
    "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'queue-user', 'queue@example.com', 'example.com')",
    [userId],
  );
  await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Queue')", [scopeId]);
  await pool.end();

  const operationId = createOperationId();
  const first = await fixtureWorker(url);
  const second = await fixtureWorker(url);
  await enqueueCommand(url, { operationId, scopeId, kind: "RETENTION_SWEEP" });
  await waitFor(async () => (await jobCount(databaseName)) === 1);
  await first.shutdown();
  await second.shutdown();
  assert.equal(await jobCount(databaseName), 1);

  const restartOperation = createOperationId();
  let opened = false;
  const hanging = await fixtureWorker(url, {
    beforeApply: () =>
      new Promise(() => {
        opened = true;
      }),
  });
  await enqueueCommand(url, { operationId: restartOperation, scopeId, kind: "RETENTION_SWEEP" }, { expireInSeconds: 2 });
  await waitFor(async () => opened);
  await hanging.shutdown({ graceful: false });
  const resumed = await fixtureWorker(url);
  await waitFor(async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const result = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM application_jobs WHERE idempotency_key = $1 AND state = 'SUCCEEDED'",
      [restartOperation],
    );
    await client.end();
    return result.rows[0]?.count === 1;
  });
  await resumed.shutdown();
  assert.equal(await jobCount(databaseName), 2);
});

test("secret fields and unknown commands are rejected", () => {
  assert.throws(() => parseJobCommand({ operationId: createOperationId(), scopeId, kind: "RETENTION_SWEEP", token: "nope" }));
  assert.throws(() => parseJobCommand({ operationId: createOperationId(), scopeId, kind: "PUBLISH" }));
});

test("same operation in two scopes does not suppress a scoped command", async (context) => {
  const name = "irl_queue_scope_regressions";
  await recreate(name); migrate(name);
  const url = databaseUrl(name);
  const pool = new pg.Pool({ connectionString: url });
  context.after(() => pool.end());
  const secondScope = createOperationId();
  for (const id of [scopeId, secondScope]) await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Queue scopes')", [id]);
  const worker = await fixtureWorker(url);
  context.after(() => worker.shutdown());
  const operationId = createOperationId();
  await Promise.all([scopeId, secondScope].map((id) => enqueueCommand(url, { operationId, scopeId: id, kind: "RETENTION_SWEEP" })));
  await waitFor(async () => (await jobCount(name)) === 2);
});

test("a principal deactivated during work cannot commit success", async (context) => {
  const name = "irl_queue_actor_regressions";
  await recreate(name); migrate(name);
  const url = databaseUrl(name);
  const pool = new pg.Pool({ connectionString: url });
  context.after(() => pool.end());
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'actor', 'actor@example.com', 'example.com')", [userId]);
  await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Actor queue')", [scopeId]);
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [scopeId, userId]);
  let hookRan = false;
  const worker = await fixtureWorker(url, { beforeApply: async () => {
    hookRan = true;
    await pool.query("UPDATE users SET status = 'DEACTIVATED' WHERE id = $1", [userId]);
  } });
  context.after(() => worker.shutdown());
  const operationId = createOperationId();
  await enqueueCommand(url, { operationId, scopeId, kind: "RETENTION_SWEEP", actorUserId: userId });
  await waitFor(async () => (await pool.query("SELECT 1 FROM application_jobs WHERE idempotency_key = $1 AND state = 'FAILED'", [operationId])).rowCount === 1);
  assert.equal(hookRan, true);
  assert.equal(await jobCount(name), 0);
});

async function fixtureWorker(url: string, options?: Parameters<typeof startCommandWorker>[1]) {
  return startCommandWorker(url, { handlers: { RETENTION_SWEEP: async () => undefined }, ...options });
}

test("unimplemented commands fail instead of reporting a completed collector", async (context) => {
  const name = "irl_queue_handler_regressions";
  await recreate(name); migrate(name);
  const url = databaseUrl(name);
  const pool = new pg.Pool({ connectionString: url });
  context.after(() => pool.end());
  await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'No handlers')", [scopeId]);
  const worker = await startCommandWorker(url);
  context.after(() => worker.shutdown());
  const operationId = createOperationId();
  await enqueueCommand(url, { operationId, scopeId, kind: "DISCOVER_POSTS" });
  await waitFor(async () => (await pool.query("SELECT 1 FROM application_jobs WHERE idempotency_key = $1 AND state = 'FAILED'", [operationId])).rowCount === 1);
  assert.equal(await jobCount(name), 0);
});
