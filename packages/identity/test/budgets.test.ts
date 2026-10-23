import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  admitProviderAttempt,
  createWorkspace,
  holdAccountCollection,
  markReservationDispatched,
  providerAllowanceState,
  providerUsageSummary,
  reconcileReservation,
  recoverStaleReservations,
  type ProviderAdmissionInput,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_budgets";
const T0 = new Date("2026-12-21T10:00:00.000Z");
const minutes = (count: number) => new Date(T0.getTime() + count * 60_000);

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
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 12 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  return pool;
}

async function user(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

async function activeAccount(pool: pg.Pool, scopeId: string, capability = "cap-1"): Promise<string> {
  const id = randomUUID();
  const profileId = randomUUID();
  await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x', $2, 'user', now())", [profileId, `ext-${id}`]);
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, $3, 'x', 'VERIFIED', 'ACTIVE', '2026-10-07T00:00:00.000Z')",
    [id, scopeId, profileId],
  );
  await pool.query(
    "INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'OFFICIAL_API', 'fixture-1', $4, 'ACTIVE')",
    [randomUUID(), scopeId, id, capability],
  );
  return id;
}

async function runFor(pool: pg.Pool, scopeId: string, accountId: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state) VALUES ($1, $2, $3, 'COLLECT', $4, 1, 'RUNNING')",
    [id, scopeId, accountId, `run:${id}`],
  );
  return id;
}

async function policy(pool: pg.Pool, input: { scopeId?: string; userId?: string; units: number; cooldown?: string; version?: number }): Promise<void> {
  await pool.query(
    `INSERT INTO usage_policies (id, scope_id, user_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version)
     VALUES ($1, $2, $3, '[]', $4, 10, $5, 0, 0, $6)`,
    [randomUUID(), input.scopeId ?? null, input.userId ?? null, input.cooldown ?? "15 minutes", input.units, input.version ?? 1],
  );
}

async function allowance(pool: pg.Pool, input: { funding?: "FREE_GRANT" | "PREPAID"; units: number; expiresAt?: Date | null; pricing?: string }): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO provider_allowances (id, provider, funding, total_units, expires_at, pricing_version, evidence_source) VALUES ($1, 'x', $2, $3, $4, $5, 'OPERATOR')",
    [id, input.funding ?? "FREE_GRANT", input.units, input.expiresAt ?? null, input.pricing ?? "price-1"],
  );
  return id;
}

function rejects(code: string) {
  return (error: unknown) => error instanceof ContractError && error.code === code;
}

async function count(pool: pg.Pool, sql: string, values: unknown[] = []): Promise<number> {
  const result = await pool.query<{ count: number }>(sql, values);
  return result.rows[0]?.count ?? 0;
}

async function fixture(pool: pg.Pool) {
  const owner = await user(pool, `owner-${randomUUID()}`);
  const member = await user(pool, `member-${randomUUID()}`);
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Alpha" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  return { owner, member, scopeId };
}

function attempt(base: { scopeId: string; accountId: string }, extra: Partial<ProviderAdmissionInput> = {}): ProviderAdmissionInput {
  return {
    workerId: "scheduler",
    scopeId: base.scopeId,
    accountId: base.accountId,
    generation: 1,
    provider: "x",
    purpose: "POST_METRICS",
    operationId: randomUUID(),
    attempt: 1,
    estimate: { units: 1n, pricingVersion: "price-1", capabilityVersion: "cap-1" },
    paidCollectionEnabled: false,
    now: T0,
    ...extra,
  };
}

test("one admission reserves nested installation, scope and requester caps; members and owners share them", async () => {
  const pool = await recreate();
  const { owner, member, scopeId } = await fixture(pool);
  await policy(pool, { units: 10 });
  await policy(pool, { scopeId, units: 3 });
  await policy(pool, { userId: member, units: 1 });
  await allowance(pool, { units: 100 });
  const accounts = await Promise.all(Array.from({ length: 5 }, () => activeAccount(pool, scopeId)));

  const first = await admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[0]! }, { actorUserId: member, workerId: undefined }));
  assert.equal(first.coalesced, false);
  assert.equal(first.dispatched, false);
  // The member's own cap is reached; the scope still has room for the owner.
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[1]! }, { actorUserId: member, workerId: undefined })), rejects("BUDGET_EXHAUSTED"));
  await admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[1]! }, { actorUserId: owner, workerId: undefined }));
  await admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[2]! }));
  // The scope cap of three applies to owners and scheduled work alike.
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[3]! }, { actorUserId: owner, workerId: undefined })), rejects("BUDGET_EXHAUSTED"));
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[3]! })), rejects("BUDGET_EXHAUSTED"));
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'provider'"), 3);

  // A later policy version for the scope replaces the earlier one; it does not add to it.
  await policy(pool, { scopeId, units: 4, version: 2 });
  await admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[3]! }));
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[4]! })), rejects("BUDGET_EXHAUSTED"));

  // A replay of the same attempt coalesces; any changed field is a conflict.
  const opId = (await pool.query("SELECT operation_id FROM budget_reservations WHERE id = $1", [first.reservationId])).rows[0].operation_id as string;
  const replay = await admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[0]! }, { actorUserId: member, workerId: undefined, operationId: opId }));
  assert.equal(replay.coalesced, true);
  assert.equal(replay.reservationId, first.reservationId);
  for (const change of [{ actorUserId: owner }, { estimate: { units: 2n, pricingVersion: "price-1", capabilityVersion: "cap-1" } }, { purpose: "DISCOVERY" as const }]) {
    await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: accounts[0]! }, { actorUserId: member, workerId: undefined, operationId: opId, ...change })), rejects("CONFLICT"));
  }
  await pool.end();
});

test("concurrent admissions never exceed a cap or overlap one account", async () => {
  const pool = await recreate();
  const { scopeId } = await fixture(pool);
  await policy(pool, { units: 5 });
  await allowance(pool, { units: 100 });
  const accounts = await Promise.all(Array.from({ length: 12 }, () => activeAccount(pool, scopeId)));
  const spread = await Promise.allSettled(accounts.map((accountId) => admitProviderAttempt(pool, attempt({ scopeId, accountId }))));
  assert.equal(spread.filter((result) => result.status === "fulfilled").length, 5);
  assert.equal(spread.filter((result) => result.status === "rejected" && rejects("BUDGET_EXHAUSTED")(result.reason)).length, 7);

  await pool.query("UPDATE usage_policies SET provider_unit_limit = 100");
  const one = await activeAccount(pool, scopeId);
  const same = await Promise.allSettled(Array.from({ length: 6 }, () => admitProviderAttempt(pool, attempt({ scopeId, accountId: one }))));
  assert.equal(same.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(same.filter((result) => result.status === "rejected" && rejects("COOLDOWN_ACTIVE")(result.reason)).length, 5);

  // The provider allowance is a cap too, shared across scopes.
  const other = await fixture(pool);
  await pool.query("UPDATE provider_allowances SET total_units = 7");
  const otherAccounts = await Promise.all(Array.from({ length: 4 }, () => activeAccount(pool, other.scopeId)));
  const shared = await Promise.allSettled(otherAccounts.map((accountId) => admitProviderAttempt(pool, attempt({ scopeId: other.scopeId, accountId }))));
  assert.equal(shared.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: false }), "EXHAUSTED");
  await pool.end();
});

test("zero, unset, paid-disabled and expired allowances admit nothing and roll back cleanly", async () => {
  const pool = await recreate();
  const { scopeId } = await fixture(pool);
  const accountId = await activeAccount(pool, scopeId);
  const reservations = () => count(pool, "SELECT count(*)::int AS count FROM budget_reservations");

  // No installation policy, then a zero provider limit.
  await allowance(pool, { units: 10 });
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId })), rejects("BUDGET_EXHAUSTED"));
  await policy(pool, { units: 0 });
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId })), rejects("BUDGET_EXHAUSTED"));
  await pool.query("UPDATE usage_policies SET provider_unit_limit = 10");

  // Unset allowance.
  await pool.query("DELETE FROM provider_allowances");
  assert.equal(await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: true }), "UNSET");
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId })), rejects("BUDGET_EXHAUSTED"));

  // A zero prepaid balance blocks paid calls even with paid collection enabled.
  await allowance(pool, { funding: "PREPAID", units: 0 });
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { paidCollectionEnabled: true })), rejects("BUDGET_EXHAUSTED"));
  // A funded prepaid balance is still refused while paid collection is off.
  await pool.query("UPDATE provider_allowances SET total_units = 50");
  assert.equal(await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: false }), "PAID_DISABLED");
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId })), rejects("BUDGET_EXHAUSTED"));
  assert.equal(await reservations(), 0);

  // An expired free grant admits nothing; nothing tops it up or falls back to another allowance.
  await pool.query("DELETE FROM provider_allowances");
  const grant = await allowance(pool, { units: 10, expiresAt: minutes(30) });
  const before = await admitProviderAttempt(pool, attempt({ scopeId, accountId }));
  await reconcileReservation(pool, { reservationId: before.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(1) });
  assert.equal(await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: false, now: minutes(31) }), "EXPIRED");
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { now: minutes(31) })), rejects("BUDGET_EXHAUSTED"));
  const stored = await pool.query("SELECT total_units::text AS units, expires_at FROM provider_allowances WHERE id = $1", [grant]);
  assert.equal(stored.rows[0].units, "10");
  assert.equal(stored.rows[0].expires_at.toISOString(), minutes(30).toISOString());
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM provider_allowances"), 1);

  // Price and capability changes invalidate an estimate before anything is reserved.
  await pool.query("UPDATE provider_allowances SET expires_at = NULL, pricing_version = 'price-2'");
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { now: minutes(40) })), rejects("CONFLICT"));
  await pool.query("UPDATE provider_allowances SET pricing_version = 'price-1'");
  await pool.query("UPDATE collector_bindings SET capability_version = 'cap-2' WHERE account_id = $1", [accountId]);
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { now: minutes(40) })), rejects("CONFLICT"));
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { now: minutes(40), generation: 2 })), rejects("CONFLICT"));
  assert.equal(await reservations(), 1);
  await pool.end();
});

test("timeout after dispatch stays reserved; retries need fresh admission, honor retry-after, and never double release", async () => {
  const pool = await recreate();
  const { member, scopeId } = await fixture(pool);
  await policy(pool, { units: 10 });
  await allowance(pool, { units: 2 });
  const accountId = await activeAccount(pool, scopeId);
  const runId = await runFor(pool, scopeId, accountId);
  const operationId = randomUUID();
  const base = { actorUserId: member, workerId: undefined, operationId };

  const first = await admitProviderAttempt(pool, attempt({ scopeId, accountId }, base));
  await markReservationDispatched(pool, { reservationId: first.reservationId, runId, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, actorUserId: member, now: minutes(0.5) });
  // A timeout known only locally keeps the dispatched reservation counted.
  assert.equal((await reconcileReservation(pool, { reservationId: first.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(1) })).state, "UNCERTAIN");
  // The same attempt cannot be resumed; a retry is the next attempt and is cooldown-exempt.
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, now: minutes(2) })), rejects("CONFLICT"));
  const second = await admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, attempt: 2, now: minutes(2) }));
  await markReservationDispatched(pool, { reservationId: second.reservationId, runId, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, actorUserId: member, now: minutes(2) });
  // The provider answered 429: a known failure is released, and its retry-after holds every attempt.
  assert.equal((await reconcileReservation(pool, { reservationId: second.reservationId, outcome: "FAILED", evidenceSource: "PROVIDER", detail: "THROTTLE", now: minutes(3) })).state, "RELEASED");
  await pool.connect().then(async (client) => {
    try { await holdAccountCollection(client, { scopeId, accountId, until: minutes(10) }); } finally { client.release(); }
  });
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, attempt: 3, now: minutes(5) })), rejects("PROVIDER_RATE_LIMITED"));
  // After the hold, the uncertain unit still counts: only one of the two allowance units remains.
  const third = await admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, attempt: 3, now: minutes(11) }));
  await assert.rejects(() => reconcileReservation(pool, { reservationId: third.reservationId, outcome: "SUCCEEDED", evidenceSource: "ESTIMATE", now: minutes(11) }), rejects("CONFLICT"));
  await markReservationDispatched(pool, { reservationId: third.reservationId, runId, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, actorUserId: member, now: minutes(11) });
  await reconcileReservation(pool, { reservationId: third.reservationId, outcome: "SUCCEEDED", observedUsage: 1n, evidenceSource: "PROVIDER", now: minutes(12) });
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, attempt: 4, now: minutes(13) })), rejects("BUDGET_EXHAUSTED"));

  // Provider evidence later settles the uncertain attempt; concurrent settlements release it exactly once.
  const settles = await Promise.allSettled(Array.from({ length: 5 }, () => reconcileReservation(pool, { reservationId: first.reservationId, outcome: "FAILED", evidenceSource: "PROVIDER", now: minutes(14) })));
  assert.equal(settles.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM usage_ledger_entries WHERE reservation_id = $1", [first.reservationId]), 1);
  await assert.rejects(() => reconcileReservation(pool, { reservationId: third.reservationId, outcome: "FAILED", evidenceSource: "PROVIDER" }), rejects("CONFLICT"));
  const fourth = await admitProviderAttempt(pool, attempt({ scopeId, accountId }, { ...base, attempt: 4, now: minutes(15) }));
  assert.equal(fourth.coalesced, false);

  const summary = await providerUsageSummary(pool, { actorUserId: member, scopeId });
  assert.deepEqual(summary, { pendingUnits: "1", uncertainUnits: "0", confirmedEstimatedUnits: "1", providerReportedUnits: "1", confirmedWithoutProviderReport: 0, released: 2 });
  const attempts = await pool.query("SELECT reconciliation_state FROM request_attempts ORDER BY dispatched_at");
  assert.deepEqual(attempts.rows.map((row) => row.reconciliation_state), ["RELEASED", "RELEASED", "CONFIRMED"]);
  await pool.end();
});

test("expired leases recover once across workers, cooldown separates new operations, and stale membership stops dispatch", async () => {
  const pool = await recreate();
  const { owner, member, scopeId } = await fixture(pool);
  await policy(pool, { units: 10, cooldown: "15 minutes" });
  await allowance(pool, { units: 10 });
  const [sent, unsent, cooling] = await Promise.all([activeAccount(pool, scopeId), activeAccount(pool, scopeId), activeAccount(pool, scopeId)]);
  const runId = await runFor(pool, scopeId, sent!);
  const dispatched = await admitProviderAttempt(pool, attempt({ scopeId, accountId: sent! }, { leaseMs: 60_000 }));
  await markReservationDispatched(pool, { reservationId: dispatched.reservationId, runId, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, leaseMs: 60_000, now: minutes(0.5) });
  const idle = await admitProviderAttempt(pool, attempt({ scopeId, accountId: unsent! }, { leaseMs: 60_000 }));
  // An expired lease can no longer dispatch.
  const idleRun = await runFor(pool, scopeId, unsent!);
  await assert.rejects(() => markReservationDispatched(pool, { reservationId: idle.reservationId, runId: idleRun, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, now: minutes(2) }), rejects("CONFLICT"));
  const sweeps = await Promise.all(Array.from({ length: 4 }, () => recoverStaleReservations(pool, { now: minutes(2) })));
  assert.equal(sweeps.reduce((sum, sweep) => sum + sweep.released, 0), 1);
  assert.equal(sweeps.reduce((sum, sweep) => sum + sweep.uncertain, 0), 1);
  const states = await pool.query("SELECT id, state FROM budget_reservations ORDER BY created_at, id");
  assert.deepEqual(new Map(states.rows.map((row) => [row.id, row.state])), new Map([[dispatched.reservationId, "UNCERTAIN"], [idle.reservationId, "RELEASED"]]));
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM usage_ledger_entries"), 1);
  await assert.rejects(() => reconcileReservation(pool, { reservationId: idle.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE" }), rejects("CONFLICT"));

  // A new operation on the same account and purpose waits out the cooldown; another purpose does not.
  const op = await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { now: minutes(3) }));
  await reconcileReservation(pool, { reservationId: op.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(3) });
  const confirmedRun = await runFor(pool, scopeId, cooling!);
  const again = await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { now: minutes(4) }));
  await markReservationDispatched(pool, { reservationId: again.reservationId, runId: confirmedRun, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, now: minutes(4) });
  await reconcileReservation(pool, { reservationId: again.reservationId, outcome: "SUCCEEDED", evidenceSource: "ESTIMATE", now: minutes(5) });
  // The manual cooldown applies to a user's new operation even after scheduled work; scheduled work is paced
  // by its cadence instead.
  const asOwner = { actorUserId: owner, workerId: undefined };
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { ...asOwner, now: minutes(10) })), rejects("COOLDOWN_ACTIVE"));
  const discovery = await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { ...asOwner, now: minutes(10), purpose: "DISCOVERY" }));
  await reconcileReservation(pool, { reservationId: discovery.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(10) });
  const scheduled = await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { now: minutes(11) }));
  await reconcileReservation(pool, { reservationId: scheduled.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(11) });
  await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { ...asOwner, now: minutes(20) })).then((admission) =>
    reconcileReservation(pool, { reservationId: admission.reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", now: minutes(20) }));

  // Membership removed after admission: the dispatch is refused and the lease later releases unsent.
  const memberAdmission = await admitProviderAttempt(pool, attempt({ scopeId, accountId: unsent! }, { actorUserId: member, workerId: undefined, now: minutes(40) }));
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [scopeId, member]);
  await assert.rejects(() => markReservationDispatched(pool, { reservationId: memberAdmission.reservationId, runId: idleRun, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, actorUserId: member, now: minutes(40) }), rejects("FORBIDDEN_SCOPE"));
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { actorUserId: member, workerId: undefined, now: minutes(60) })), rejects("FORBIDDEN_SCOPE"));
  // A disconnect after admission fences the dispatch too.
  const fenced = await admitProviderAttempt(pool, attempt({ scopeId, accountId: cooling! }, { now: minutes(60) }));
  await pool.query("UPDATE scope_accounts SET generation = 2, connection_status = 'DISCONNECTED' WHERE id = $1", [cooling]);
  await assert.rejects(() => markReservationDispatched(pool, { reservationId: fenced.reservationId, runId: confirmedRun, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: false, now: minutes(60) }), rejects("CONFLICT"));
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM request_attempts"), 2);
  await pool.end();
});

test("dispatch re-checks holds, allowance and capability; replays do not extend leases; reported usage counts", async () => {
  const pool = await recreate();
  const { scopeId } = await fixture(pool);
  await policy(pool, { units: 100 });
  const grant = await allowance(pool, { units: 5 });
  const [held, expiring, other] = await Promise.all([activeAccount(pool, scopeId), activeAccount(pool, scopeId), activeAccount(pool, scopeId)]);
  const dispatch = (reservationId: string, runId: string, now: Date, extra: { paidCollectionEnabled?: boolean } = {}) =>
    markReservationDispatched(pool, { reservationId, runId, endpointFamily: "post_metrics", generation: 1, paidCollectionEnabled: extra.paidCollectionEnabled ?? false, now });

  // A retry-after hold recorded after admission stops the dispatch.
  const first = await admitProviderAttempt(pool, attempt({ scopeId, accountId: held! }));
  await pool.query("UPDATE scope_accounts SET collection_not_before = $2 WHERE id = $1", [held, minutes(10)]);
  const heldRun = await runFor(pool, scopeId, held!);
  await assert.rejects(() => dispatch(first.reservationId, heldRun, minutes(1)), rejects("PROVIDER_RATE_LIMITED"));
  // A replayed admission keeps the original lease.
  const opId = (await pool.query("SELECT operation_id FROM budget_reservations WHERE id = $1", [first.reservationId])).rows[0].operation_id as string;
  const replay = await admitProviderAttempt(pool, attempt({ scopeId, accountId: held! }, { operationId: opId, now: minutes(4) }));
  assert.equal(replay.leaseUntil.getTime(), first.leaseUntil.getTime());

  // A disabled allowance, a price change or a capability change after admission stop the dispatch.
  const second = await admitProviderAttempt(pool, attempt({ scopeId, accountId: expiring! }));
  const run = await runFor(pool, scopeId, expiring!);
  await pool.query("UPDATE provider_allowances SET disabled_at = now() WHERE id = $1", [grant]);
  await assert.rejects(() => dispatch(second.reservationId, run, minutes(1)), rejects("BUDGET_EXHAUSTED"));
  await pool.query("UPDATE provider_allowances SET disabled_at = NULL, pricing_version = 'price-2' WHERE id = $1", [grant]);
  await assert.rejects(() => dispatch(second.reservationId, run, minutes(1)), rejects("CONFLICT"));
  await pool.query("UPDATE provider_allowances SET pricing_version = 'price-1', expires_at = $2 WHERE id = $1", [grant, minutes(2)]);
  await assert.rejects(() => dispatch(second.reservationId, run, minutes(3)), rejects("BUDGET_EXHAUSTED"));
  await pool.query("UPDATE provider_allowances SET expires_at = NULL WHERE id = $1", [grant]);
  await pool.query("UPDATE collector_bindings SET capability_version = 'cap-2' WHERE account_id = $1", [expiring]);
  await assert.rejects(() => dispatch(second.reservationId, run, minutes(1)), rejects("CONFLICT"));
  await pool.query("UPDATE collector_bindings SET capability_version = 'cap-1' WHERE account_id = $1", [expiring]);
  assert.equal(await count(pool, "SELECT count(*)::int AS count FROM request_attempts"), 0);

  // A lease is capped at the allowance expiry, and dispatch renews it for the call.
  await pool.query("UPDATE provider_allowances SET expires_at = $2 WHERE id = $1", [grant, minutes(3)]);
  const capped = await admitProviderAttempt(pool, attempt({ scopeId, accountId: other! }, { now: minutes(2) }));
  assert.equal(capped.leaseUntil.toISOString(), minutes(3).toISOString());
  await pool.query("UPDATE provider_allowances SET expires_at = NULL WHERE id = $1", [grant]);
  const otherRun = await runFor(pool, scopeId, other!);
  const renewed = await dispatch(capped.reservationId, otherRun, minutes(2.5));
  assert.equal(renewed.leaseUntil.toISOString(), new Date(minutes(2.5).getTime() + 5 * 60_000).toISOString());

  // The provider reported 3 units for a 1-unit estimate: the cap now counts 3; the ledger keeps both.
  await reconcileReservation(pool, { reservationId: capped.reservationId, outcome: "SUCCEEDED", observedUsage: 3n, evidenceSource: "PROVIDER", now: minutes(3) });
  const ledger = await pool.query("SELECT estimated_usage::text AS estimated, observed_usage::text AS observed FROM usage_ledger_entries WHERE reservation_id = $1", [capped.reservationId]);
  assert.deepEqual(ledger.rows[0], { estimated: "1", observed: "3" });
  // Five units: three confirmed plus two pending (first and second) leaves none for another attempt.
  const fresh = await activeAccount(pool, scopeId);
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: fresh }, { now: minutes(4) })), rejects("BUDGET_EXHAUSTED"));

  // A new operation cannot skip the cooldown by starting at attempt 2.
  await assert.rejects(() => admitProviderAttempt(pool, attempt({ scopeId, accountId: fresh }, { attempt: 2, now: minutes(4) })), rejects("CONFLICT"));
  await pool.end();
});
