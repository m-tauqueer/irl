import assert from "node:assert/strict";
import test from "node:test";
import { PgBoss } from "pg-boss";
import { ContractError } from "@ca/contracts";
import { FIXTURE_COLLECTORS, createCollectorRegistry, fixtureCollectorRuntime, productionCollectorRegistry } from "@ca/domain";
import { COMMAND_QUEUE, requestAccountRefresh } from "../src/index.js";
import { countRows, freshDatabase, insertConnectedAccount, insertLimits, insertUser, insertWorkspace } from "./helpers.js";

function rejects(code: string) {
  return (error: unknown) => error instanceof ContractError && error.code === code;
}

test("members and tabs coalesce one refresh; replay, stale membership, zero allowance and unavailable collectors queue nothing", async (context) => {
  const { url, pool } = await freshDatabase("irl_queue_refresh");
  context.after(() => pool.end());
  const boss = new PgBoss({ connectionString: url, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  context.after(() => boss.stop({ graceful: false }));
  let outbound = 0;
  const registry = createCollectorRegistry([fixtureCollectorRuntime({
    adapterVersion: "fixture-1",
    definition: FIXTURE_COLLECTORS[2]!,
    fetchPostMetrics: async () => { outbound += 1; throw new Error("not reached"); },
  })], { allowFixtures: true, nodeEnv: "test" });
  const owner = await insertUser(pool, "owner");
  const memberA = await insertUser(pool, "member-a");
  const memberB = await insertUser(pool, "member-b");
  const scopeId = await insertWorkspace(pool, [{ userId: owner, role: "OWNER" }, { userId: memberA, role: "MEMBER" }, { userId: memberB, role: "MEMBER" }]);
  const { accountId } = await insertConnectedAccount(pool, scopeId);
  await insertLimits(pool, { refresh: 10 });
  const request = (actorUserId: string, requestIdentity: string, extra: Partial<Parameters<typeof requestAccountRefresh>[2]> = {}) =>
    requestAccountRefresh(pool, boss, { actorUserId, scopeId, accountId, requestIdentity, registry, paidCollectionEnabled: false, ...extra });
  const queued = () => countRows(pool, "SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1", [COMMAND_QUEUE]);

  // Two members (and two tabs of one member) asking at once share one job and one request reservation.
  const results = await Promise.all([request(memberA, "tab-1"), request(memberA, "tab-2"), request(memberB, "tab-1")]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["COALESCED", "COALESCED", "QUEUED"]);
  assert.equal(new Set(results.map((result) => result.operationId)).size, 1);
  assert.equal(results.every((result) => result.dispatched === false), true);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM application_jobs"), 1);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'refresh'"), 1);
  assert.equal(await queued(), 1);
  const queuedResult = results.find((result) => result.status === "QUEUED")!;

  // Replaying the same requests: the accepted one is REPLAYED, the others still join the in-flight job.
  const replays = await Promise.all([request(memberA, "tab-1"), request(memberA, "tab-2"), request(memberB, "tab-1")]);
  assert.deepEqual(replays.map((result) => result.status).sort(), ["COALESCED", "COALESCED", "REPLAYED"]);
  assert.equal(replays.every((result) => result.operationId === queuedResult.operationId), true);
  assert.equal(await queued(), 1);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'refresh'"), 1);

  // Stale membership is refused before any reservation or job.
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [scopeId, memberB]);
  await assert.rejects(() => request(memberB, "tab-9"), rejects("FORBIDDEN_SCOPE"));

  // Once the job finishes, a new request queues new work.
  await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED'");
  const next = await request(owner, "later");
  assert.equal(next.status, "QUEUED");
  assert.notEqual(next.operationId, queuedResult.operationId);
  await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED'");

  // Zero request allowance and an exhausted provider allowance stop before anything is counted or queued.
  const reservationsBefore = await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations");
  await pool.query("UPDATE usage_policies SET refresh_request_limit = 0");
  await assert.rejects(() => request(memberA, "zero"), rejects("BUDGET_EXHAUSTED"));
  await pool.query("UPDATE usage_policies SET refresh_request_limit = 10");
  await pool.query("UPDATE provider_allowances SET total_units = 0");
  await assert.rejects(() => request(memberA, "no-credit"), rejects("BUDGET_EXHAUSTED"));
  await pool.query("UPDATE provider_allowances SET total_units = 1000, expires_at = now() - interval '1 minute'");
  await assert.rejects(() => request(memberA, "expired"), rejects("BUDGET_EXHAUSTED"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations"), reservationsBefore);

  // Production wiring resolves only the refusing live X collector: no reservation, no job, no queue connection.
  await pool.query("UPDATE provider_allowances SET expires_at = NULL");
  let opened = false;
  await assert.rejects(
    () => requestAccountRefresh(pool, async () => { opened = true; return boss; }, { actorUserId: memberA, scopeId, accountId, requestIdentity: "live", registry: productionCollectorRegistry(), paidCollectionEnabled: false }),
    rejects("CAPABILITY_UNAVAILABLE"),
  );
  await pool.query("UPDATE collector_bindings SET adapter_version = 'x-oauth-pkce-v1' WHERE account_id = $1", [accountId]);
  await assert.rejects(() => request(memberA, "live-binding", { registry: productionCollectorRegistry() }), rejects("CAPABILITY_UNAVAILABLE"));
  await assert.rejects(() => request(memberA, "fixture-without-binding"), rejects("CAPABILITY_UNAVAILABLE"));
  assert.equal(opened, false);
  // A manual-only account cannot be refreshed and a foreign account is not found.
  await pool.query("UPDATE scope_accounts SET connection_status = 'REAUTH_REQUIRED' WHERE id = $1", [accountId]);
  await assert.rejects(() => request(memberA, "reauth"), rejects("REAUTH_REQUIRED"));
  const otherScope = await insertWorkspace(pool, [{ userId: memberA, role: "MEMBER" }]);
  const foreign = await insertConnectedAccount(pool, otherScope);
  await assert.rejects(() => requestAccountRefresh(pool, boss, { actorUserId: memberA, scopeId, accountId: foreign.accountId, requestIdentity: "foreign", registry, paidCollectionEnabled: false }), rejects("NOT_FOUND"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations"), reservationsBefore);
  assert.equal(await queued(), 2);
  assert.equal(outbound, 0);
  // Fixture collectors cannot enter a production registry.
  assert.throws(() => createCollectorRegistry([fixtureCollectorRuntime({ adapterVersion: "x-oauth-pkce-v1", definition: FIXTURE_COLLECTORS[2]! })], { allowFixtures: false }));
  assert.throws(() => createCollectorRegistry([fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS[2]! })], { allowFixtures: true, nodeEnv: "production" }));
});

test("a dead queue job frees its in-flight slot; equal request names from two users never collide; holds and zero unit limits refuse early", async (context) => {
  const { url, pool } = await freshDatabase("irl_queue_refresh_dead");
  context.after(() => pool.end());
  const boss = new PgBoss({ connectionString: url, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  context.after(() => boss.stop({ graceful: false }));
  const registry = createCollectorRegistry([fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS[2]! })], { allowFixtures: true, nodeEnv: "test" });
  const memberA = await insertUser(pool, "dead-a");
  const memberB = await insertUser(pool, "dead-b");
  const scopeId = await insertWorkspace(pool, [{ userId: memberA, role: "OWNER" }, { userId: memberB, role: "MEMBER" }]);
  const { accountId } = await insertConnectedAccount(pool, scopeId);
  await insertLimits(pool, { refresh: 10 });
  const request = (actorUserId: string, requestIdentity: string) => requestAccountRefresh(pool, boss, { actorUserId, scopeId, accountId, requestIdentity, registry, paidCollectionEnabled: false });

  const first = await request(memberA, "same-name");
  // The queue row disappears (worker crash after retries, manual purge): the application job is not in flight.
  await pool.query("DELETE FROM pgboss.job WHERE name = $1", [COMMAND_QUEUE]);
  const second = await request(memberB, "same-name");
  assert.equal(second.status, "QUEUED");
  assert.notEqual(second.operationId, first.operationId);
  const states = await pool.query("SELECT idempotency_key, state FROM application_jobs ORDER BY created_at");
  assert.deepEqual(states.rows.map((row) => row.state), ["FAILED", "PENDING"]);
  // A live queue row keeps the slot.
  assert.equal((await request(memberA, "third")).status, "COALESCED");

  await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED'");
  await pool.query("UPDATE scope_accounts SET collection_not_before = now() + interval '10 minutes' WHERE id = $1", [accountId]);
  await assert.rejects(() => request(memberA, "held"), rejects("PROVIDER_RATE_LIMITED"));
  await pool.query("UPDATE scope_accounts SET collection_not_before = NULL WHERE id = $1", [accountId]);
  await pool.query("INSERT INTO usage_policies (id, scope_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version) VALUES (gen_random_uuid(), $1, '[]', '15 minutes', 10, 0, 0, 0, 1)", [scopeId]);
  await assert.rejects(() => request(memberA, "zero-units"), rejects("BUDGET_EXHAUSTED"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'refresh'"), 2);
});
