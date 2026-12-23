import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { ContractError } from "@ca/contracts";
import {
  FIXTURE_COLLECTORS,
  ProviderCallError,
  createCollectorRegistry,
  fixtureCollectorRuntime,
  type CollectorRuntime,
  type PostMetricsResponse,
} from "@ca/domain";
import { collectionStatus } from "@ca/identity";
import { COMMAND_QUEUE, PermanentJobError, TransientJobError, collectionHandlers, runSchedulerTick, startCommandWorker, type JobCommand, type JobKind } from "../src/index.js";
import { countRows, freshDatabase, insertConnectedAccount, insertLimits, insertUser, insertWorkspace, waitFor } from "./helpers.js";

const T0 = new Date("2027-03-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface FixtureState {
  now: Date;
  calls: Array<{ kind: string; ids?: string[]; fields?: string[]; cursor?: string | null }>;
  likes: number;
  fetchErrors: Set<string>;
  followers: number;
  reportedUnits: bigint | null;
  next: ((request: { externalPostIds: string[]; fields: string[] }) => Promise<PostMetricsResponse>) | null;
  pages: Record<string, { posts: Array<{ id: string; publishedAt: Date | null; kind: "post" | "reply" | "repost" }>; next: string | null }>;
  failCursors: Set<string>;
}

function fixtureRuntime(state: FixtureState, adapterVersion = "fixture-1"): CollectorRuntime {
  return fixtureCollectorRuntime({
    adapterVersion,
    definition: FIXTURE_COLLECTORS[2]!,
    fetchPostMetrics: async (_context, request) => {
      state.calls.push({ kind: "posts", ids: request.externalPostIds, fields: request.fields });
      if (state.next) return state.next(request);
      const observedAt = new Date(state.now);
      return {
        observedAt,
        reportedUnits: state.reportedUnits,
        posts: request.externalPostIds.map((id) => state.fetchErrors.has(id)
          ? { externalPostId: id, error: "FETCH_ERROR" as const }
          : { externalPostId: id, observationKey: `${id}@${observedAt.toISOString()}`, metrics: request.fields.map((name) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value: String(state.likes) })) }),
      };
    },
    fetchAccountMetrics: async () => {
      state.calls.push({ kind: "account" });
      const observedAt = new Date(state.now);
      return { observedAt, observationKey: `followers@${observedAt.toISOString()}`, metrics: [{ name: "followers", availability: "PRESENT", quality: "EXACT", value: String(state.followers) }], reportedUnits: state.reportedUnits };
    },
    discoverPage: async (_context, cursor) => {
      state.calls.push({ kind: "discovery", cursor });
      if (cursor && state.failCursors.has(cursor)) throw new ProviderCallError(422);
      const page = state.pages[cursor ?? "start"]!;
      const observedAt = new Date(state.now);
      return {
        observedAt,
        nextCursor: page.next,
        reportedUnits: null,
        posts: page.posts.map((post) => ({ externalPostId: post.id, publishedAt: post.publishedAt, kind: post.kind, observationKey: `${post.id}@${observedAt.toISOString()}`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1" }] })),
      };
    },
  });
}

function newState(): FixtureState {
  return { now: new Date(T0), calls: [], likes: 5, fetchErrors: new Set(), followers: 100, reportedUnits: null, next: null, pages: {}, failCursors: new Set() };
}

async function insertPost(pool: pg.Pool, scopeId: string, accountId: string, externalPostId: string, publishedAt: Date): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, $4, $5, $5, 'OFFICIAL_API')",
    [id, scopeId, accountId, externalPostId, publishedAt],
  );
  return id;
}

function rejects(code: string) {
  return (error: unknown) => error instanceof ContractError && error.code === code;
}

function jobContext() {
  return { retryCount: 0, retryLimit: 3, signal: new AbortController().signal };
}

async function setup(name: string) {
  const { url, pool } = await freshDatabase(name);
  const owner = await insertUser(pool, `${name}-owner`);
  const member = await insertUser(pool, `${name}-member`);
  const scopeId = await insertWorkspace(pool, [{ userId: owner, role: "OWNER" }, { userId: member, role: "MEMBER" }]);
  const { accountId, bindingId } = await insertConnectedAccount(pool, scopeId);
  await insertLimits(pool, { refresh: 50, units: 1000, allowanceUnits: 1000 });
  return { url, pool, owner, member, scopeId, accountId, bindingId };
}

test("handlers collect through admission with real times, partial responses, age-limited private fields and separate follower snapshots", async (context) => {
  const { pool, member, scopeId, accountId } = await setup("irl_collect_handlers");
  context.after(() => pool.end());
  const state = newState();
  let substituted = 0;
  const other = fixtureCollectorRuntime({ adapterVersion: "fixture-2", definition: FIXTURE_COLLECTORS[2]!, fetchPostMetrics: async () => { substituted += 1; throw new Error("never"); } });
  const registry = createCollectorRegistry([fixtureRuntime(state), other], { allowFixtures: true, nodeEnv: "test" });
  const handlers = collectionHandlers({ pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock: () => new Date(state.now), callTimeoutMs: 200, leaseMarginMs: 1000 });
  const run = (kind: JobKind, extra: Partial<JobCommand> = {}) => {
    const command: JobCommand = { operationId: randomUUID(), scopeId, kind, accountId, generation: 1, ...extra };
    return { command, done: handlers[kind]!(command, jobContext()) };
  };
  const young = await insertPost(pool, scopeId, accountId, "young", new Date(T0.getTime() - 2 * HOUR));
  const mid = await insertPost(pool, scopeId, accountId, "mid", new Date(T0.getTime() - 3 * DAY));
  const old = await insertPost(pool, scopeId, accountId, "old", new Date(T0.getTime() - 40 * DAY));
  await insertPost(pool, scopeId, accountId, "ancient", new Date(T0.getTime() - 100 * DAY));
  const snapshots = (postId: string) => pool.query("SELECT observed_at, likes::text, impressions::text, metric_metadata, source_kind, trust FROM post_snapshots WHERE post_id = $1 ORDER BY observed_at", [postId]).then((result) => result.rows);

  // The most overdue group goes first: the 40-day post, without its expired private field. Posts past the
  // age bound are never requested.
  const first = run("COLLECT_POST_METRICS");
  await first.done;
  assert.deepEqual(state.calls, [{ kind: "posts", ids: ["old"], fields: ["likes", "replies", "reposts"] }]);
  const oldRows = await snapshots(old);
  assert.equal(oldRows.length, 1);
  assert.equal(oldRows[0].observed_at.toISOString(), T0.toISOString());
  assert.equal(oldRows[0].likes, "5");
  assert.equal(oldRows[0].impressions, null);
  assert.deepEqual(oldRows[0].metric_metadata.impressions, { availability: "WINDOW_EXPIRED", quality: "EXACT" });
  assert.deepEqual([oldRows[0].source_kind, oldRows[0].trust], ["OFFICIAL_API", "API_VERIFIED"]);
  // A repeated delivery of a finished operation does nothing.
  await handlers.COLLECT_POST_METRICS!(first.command, jobContext());
  assert.equal(state.calls.length, 1);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM request_attempts"), 1);

  // A member's refresh inside the manual cooldown makes no call and records why.
  state.now = new Date(T0.getTime() + 60_000);
  const cooling = run("COLLECT_POST_METRICS", { actorUserId: member });
  await assert.rejects(cooling.done, rejects("COOLDOWN_ACTIVE"));
  assert.equal(state.calls.length, 1);

  // Twenty minutes later the young group is collected, most overdue first. One post fails: the run is PARTIAL, the failed post
  // gets no snapshot (not a zero), and the young post keeps its private field.
  state.now = new Date(T0.getTime() + 20 * 60_000);
  state.fetchErrors.add("mid");
  state.likes = 7;
  const partial = run("COLLECT_POST_METRICS");
  await partial.done;
  assert.deepEqual(state.calls.at(-1), { kind: "posts", ids: ["mid", "young"], fields: ["impressions", "likes", "replies", "reposts"] });
  assert.equal((await snapshots(mid)).length, 0);
  const youngRows = await snapshots(young);
  assert.deepEqual([youngRows[0].likes, youngRows[0].impressions], ["7", "7"]);
  const partialRun = await pool.query("SELECT state, failure_reason, result_counts FROM collection_runs WHERE idempotency_key = $1", [`operation:${partial.command.operationId}`]);
  assert.deepEqual([partialRun.rows[0].state, partialRun.rows[0].failure_reason], ["SUCCEEDED", "PARTIAL"]);
  assert.equal(partialRun.rows[0].result_counts.failed, 1);

  // Follower snapshots are separate from post snapshots.
  state.now = new Date(T0.getTime() + 21 * 60_000);
  await run("COLLECT_ACCOUNT_METRICS").done;
  const followers = await pool.query("SELECT followers::text, measurement_kind FROM account_snapshots WHERE account_id = $1", [accountId]);
  assert.deepEqual(followers.rows, [{ followers: "100", measurement_kind: "POINT_IN_TIME" }]);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), 2);

  // A timeout after dispatch keeps the attempt reserved; the retry is admitted again and collects once.
  state.now = new Date(T0.getTime() + 45 * 60_000);
  state.fetchErrors.clear();
  state.next = () => new Promise(() => undefined);
  const timed = run("COLLECT_POST_METRICS");
  await assert.rejects(timed.done, (error: unknown) => error instanceof TransientJobError);
  state.next = null;
  state.now = new Date(T0.getTime() + 46 * 60_000);
  await handlers.COLLECT_POST_METRICS!(timed.command, jobContext());
  const attempts = await pool.query("SELECT attempt, state FROM budget_reservations WHERE operation_id = $1 ORDER BY attempt", [timed.command.operationId]);
  assert.deepEqual(attempts.rows, [{ attempt: 1, state: "UNCERTAIN" }, { attempt: 2, state: "CONFIRMED" }]);
  assert.equal((await snapshots(mid)).length, 1);

  // A 429 releases the attempt with provider evidence and holds the account until retry-after.
  state.now = new Date(T0.getTime() + 2 * HOUR);
  state.next = async () => { throw new ProviderCallError(429, 600); };
  const throttled = run("COLLECT_POST_METRICS");
  await assert.rejects(throttled.done, (error: unknown) => error instanceof PermanentJobError);
  state.next = null;
  const hold = await pool.query("SELECT collection_not_before FROM scope_accounts WHERE id = $1", [accountId]);
  assert.equal(hold.rows[0].collection_not_before.toISOString(), new Date(state.now.getTime() + 600_000).toISOString());
  assert.equal((await pool.query("SELECT state FROM budget_reservations WHERE operation_id = $1", [throttled.command.operationId])).rows[0].state, "RELEASED");
  const callsBeforeHold = state.calls.length;
  state.now = new Date(state.now.getTime() + 5 * 60_000);
  await assert.rejects(run("COLLECT_POST_METRICS").done, rejects("PROVIDER_RATE_LIMITED"));
  assert.equal(state.calls.length, callsBeforeHold);

  // An expired allowance stops collection: no call, no other collector, no recharge.
  state.now = new Date(T0.getTime() + 4 * HOUR);
  await pool.query("UPDATE provider_allowances SET expires_at = $1", [new Date(state.now.getTime() - 1000)]);
  await assert.rejects(run("COLLECT_POST_METRICS").done, rejects("BUDGET_EXHAUSTED"));
  assert.equal(state.calls.length, callsBeforeHold);
  assert.equal(substituted, 0);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM provider_allowances WHERE total_units = 1000"), 1);
  await pool.query("UPDATE provider_allowances SET expires_at = NULL");

  // A member's refresh whose membership is removed mid-call: usage stays confirmed, nothing is committed.
  state.now = new Date(T0.getTime() + 6 * HOUR);
  state.next = async (request) => {
    await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE user_id = $1", [member]);
    return { observedAt: new Date(state.now), reportedUnits: 2n, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@stale`, metrics: request.fields.map((name) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value: "9" })) })) };
  };
  const snapshotsBefore = await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots");
  const stale = run("COLLECT_POST_METRICS", { actorUserId: member });
  await assert.rejects(stale.done, rejects("FORBIDDEN_SCOPE"));
  state.next = null;
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), snapshotsBefore);
  const kept = await pool.query("SELECT state, reserved_quantity::text AS quantity FROM budget_reservations WHERE operation_id = $1", [stale.command.operationId]);
  assert.deepEqual(kept.rows[0], { state: "CONFIRMED", quantity: "2" });
  await pool.query("UPDATE memberships SET status = 'ACTIVE' WHERE user_id = $1", [member]);

  // A disconnect between the call and the commit fences the write.
  state.now = new Date(T0.getTime() + 8 * HOUR);
  state.next = async (request) => {
    await pool.query("UPDATE scope_accounts SET generation = 2 WHERE id = $1", [accountId]);
    return { observedAt: new Date(state.now), reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@fenced`, metrics: [] })) };
  };
  await assert.rejects(run("COLLECT_POST_METRICS").done, rejects("CONFLICT"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), snapshotsBefore);

  // Run health keeps attempt and success freshness apart.
  const status = await collectionStatus(pool, { actorUserId: member, scopeId });
  const metrics = status[0]!.purposes.find((purpose) => purpose.purpose === "POST_METRICS")!;
  assert.equal(metrics.lastOutcome, "FAILED");
  assert.equal(metrics.lastFailureReason, "CONFLICT");
  assert.equal(metrics.lastAttemptAt, new Date(T0.getTime() + 8 * HOUR).toISOString());
  assert.equal(metrics.lastSuccessAt, new Date(T0.getTime() + 46 * 60_000).toISOString());
  assert.equal(status[0]!.lastFollowerObservationAt, new Date(T0.getTime() + 21 * 60_000).toISOString());
});

test("a database failure after a captured response never repeats the provider call, and a crash after dispatch is not overlapped", async (context) => {
  const { pool, scopeId, accountId } = await setup("irl_collect_capture");
  context.after(() => pool.end());
  const state = newState();
  const registry = createCollectorRegistry([fixtureRuntime(state)], { allowFixtures: true, nodeEnv: "test" });
  const handlers = collectionHandlers({ pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock: () => new Date(state.now), callTimeoutMs: 200, leaseMarginMs: 1000 });
  const postId = await insertPost(pool, scopeId, accountId, "p1", new Date(T0.getTime() - HOUR));
  const command: JobCommand = { operationId: randomUUID(), scopeId, kind: "COLLECT_POST_METRICS", accountId, generation: 1 };

  await pool.query(`CREATE FUNCTION fail_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'database unavailable'; END; $$`);
  await pool.query("CREATE TRIGGER fail_snapshot BEFORE INSERT ON post_snapshots FOR EACH ROW EXECUTE FUNCTION fail_snapshot()");
  await assert.rejects(handlers.COLLECT_POST_METRICS!(command, jobContext()), /database unavailable/);
  assert.equal(state.calls.length, 1);
  assert.equal((await pool.query("SELECT state FROM budget_reservations WHERE operation_id = $1", [command.operationId])).rows[0].state, "CONFIRMED");
  await pool.query("DROP TRIGGER fail_snapshot ON post_snapshots");
  state.now = new Date(T0.getTime() + 60_000);
  await handlers.COLLECT_POST_METRICS!(command, jobContext());
  assert.equal(state.calls.length, 1);
  const stored = await pool.query("SELECT observed_at FROM post_snapshots WHERE post_id = $1", [postId]);
  assert.deepEqual(stored.rows.map((row) => row.observed_at.toISOString()), [T0.toISOString()]);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'provider'"), 1);

  // A delivery that died after dispatch left its attempt PENDING and leased. A redelivery backs off while
  // the lease lasts, then records the attempt as UNCERTAIN and makes a fresh, admitted attempt.
  state.now = new Date(T0.getTime() + 2 * HOUR);
  state.next = () => new Promise(() => undefined);
  const crashed: JobCommand = { ...command, operationId: randomUUID() };
  const dying = handlers.COLLECT_POST_METRICS!(crashed, { ...jobContext(), signal: new AbortController().signal });
  await waitFor(async () => (await countRows(pool, "SELECT count(*)::int AS count FROM request_attempts WHERE attempt_identity LIKE $1", [`${crashed.operationId}:%`])) === 1);
  // Simulate the crash: the dead delivery never reconciles, so put the row back as it would be found.
  await assert.rejects(dying, (error: unknown) => error instanceof TransientJobError);
  await pool.query("UPDATE budget_reservations SET state = 'PENDING' WHERE operation_id = $1", [crashed.operationId]);
  await pool.query("DELETE FROM usage_ledger_entries WHERE reservation_id IN (SELECT id FROM budget_reservations WHERE operation_id = $1)", [crashed.operationId]);
  state.next = null;
  await assert.rejects(handlers.COLLECT_POST_METRICS!(crashed, jobContext()), (error: unknown) => error instanceof TransientJobError);
  assert.equal(state.calls.length, 2);
  state.now = new Date(state.now.getTime() + 5000);
  await handlers.COLLECT_POST_METRICS!(crashed, jobContext());
  const crashedAttempts = await pool.query("SELECT attempt, state FROM budget_reservations WHERE operation_id = $1 ORDER BY attempt", [crashed.operationId]);
  assert.deepEqual(crashedAttempts.rows, [{ attempt: 1, state: "UNCERTAIN" }, { attempt: 2, state: "CONFIRMED" }]);
  assert.equal(state.calls.length, 3);
});

test("the scheduler plans bounded, non-overlapping work that survives restarts; two schedulers are safe; missed runs plan once", async (context) => {
  const { url, pool, scopeId, accountId } = await setup("irl_collect_scheduler");
  context.after(() => pool.end());
  const boss = new PgBoss({ connectionString: url, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  context.after(() => boss.stop({ graceful: false }));
  const state = newState();
  const registry = createCollectorRegistry([fixtureRuntime(state)], { allowFixtures: true, nodeEnv: "test" });
  const paused = await insertConnectedAccount(pool, scopeId);
  await pool.query("UPDATE scope_accounts SET connection_status = 'PAUSED' WHERE id = $1", [paused.accountId]);
  const live = await insertConnectedAccount(pool, scopeId, { adapterVersion: "x-oauth-pkce-v1", capabilityVersion: "x-login-pending-v1" });
  await insertPost(pool, scopeId, accountId, "young", new Date(T0.getTime() - HOUR));
  const tick = (now: Date) => runSchedulerTick({ pool, boss, registry, paidCollectionEnabled: false, workerId: "scheduler:test", clock: () => now });
  const jobs = () => countRows(pool, "SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1", [COMMAND_QUEUE]);
  const finishAll = () => pool.query("UPDATE application_jobs SET state = 'SUCCEEDED'");

  // A scheduler that cannot take the tick lock does nothing.
  const holder = new pg.Client({ connectionString: url });
  await holder.connect();
  await holder.query("SELECT pg_advisory_lock(hashtextextended('irl.collection-scheduler', 0))");
  const blocked = await tick(T0);
  assert.deepEqual([blocked.ran, blocked.planned.length], [false, 0]);
  await holder.query("SELECT pg_advisory_unlock(hashtextextended('irl.collection-scheduler', 0))");
  await holder.end();

  // Two schedulers at once plan one job for the account: post metrics first, the other purposes deferred.
  const [left, right] = await Promise.all([tick(T0), tick(T0)]);
  const planned = [...left.planned, ...right.planned];
  assert.deepEqual(planned.map((item) => [item.accountId, item.purpose]), [[accountId, "POST_METRICS"]]);
  assert.equal(await jobs(), 1);
  // A paused account gets no schedule; the live X binding is skipped because its collector refuses.
  const skipped = [...left.skipped, ...right.skipped];
  assert.equal(skipped.filter((item) => item.accountId === live.accountId && item.reason === "CAPABILITY_UNAVAILABLE").length, 3);
  assert.equal(skipped.some((item) => item.accountId === paused.accountId), false);
  assert.deepEqual(skipped.filter((item) => item.accountId === accountId).map((item) => item.reason).sort(), ["ACCOUNT_BUSY", "ACCOUNT_BUSY"]);

  // A restarted scheduler (fresh options, same database) plans nothing while any collection for the account is in flight.
  await pool.query("UPDATE collection_schedules SET next_run_at = $1 WHERE account_id = $2", [new Date(T0.getTime() + HOUR), accountId]);
  const restarted = await tick(new Date(T0.getTime() + 2 * HOUR));
  assert.equal(restarted.planned.length, 0);
  assert.deepEqual(restarted.skipped.filter((item) => item.accountId === accountId).map((item) => item.reason), ["IN_FLIGHT", "IN_FLIGHT", "IN_FLIGHT"]);
  assert.equal(await jobs(), 1);

  // Work finishes; hours pass with no ticks. Each purpose is planned once, not once per missed slot.
  await finishAll();
  await pool.query("UPDATE collection_schedules SET next_run_at = $1 WHERE account_id = $2", [new Date(T0.getTime() + 3 * HOUR), accountId]);
  const plannedPurposes: string[] = [];
  for (const minutes of [0, 2, 4, 6]) {
    const result = await tick(new Date(T0.getTime() + 10 * HOUR + minutes * 60_000));
    plannedPurposes.push(...result.planned.filter((item) => item.accountId === accountId).map((item) => item.purpose));
    await finishAll();
  }
  assert.deepEqual(plannedPurposes, ["POST_METRICS", "DISCOVERY", "ACCOUNT_METRICS"]);
  assert.equal(await jobs(), 4);
  const schedules = await pool.query("SELECT purpose, next_run_at FROM collection_schedules WHERE account_id = $1 ORDER BY purpose", [accountId]);
  assert.deepEqual(schedules.rows.map((row) => [row.purpose, row.next_run_at.toISOString()]), [
    ["ACCOUNT_METRICS", new Date(T0.getTime() + 34 * HOUR + 4 * 60_000).toISOString()],
    ["DISCOVERY", new Date(T0.getTime() + 14 * HOUR + 2 * 60_000).toISOString()],
    ["POST_METRICS", new Date(T0.getTime() + 11 * HOUR).toISOString()],
  ]);

  // Zero scope limits pause automation too; expired credit pauses every purpose; nothing is queued.
  await pool.query("UPDATE collection_schedules SET next_run_at = $1", [new Date(T0.getTime() + 5 * HOUR)]);
  await pool.query("INSERT INTO usage_policies (id, scope_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version) VALUES (gen_random_uuid(), $1, '[]', '15 minutes', 10, 0, 0, 0, 1)", [scopeId]);
  const limited = await tick(new Date(T0.getTime() + 40 * HOUR));
  assert.deepEqual([...new Set(limited.skipped.filter((item) => item.accountId === accountId).map((item) => item.reason))], ["BUDGET_PAUSED_LIMITS"]);
  await pool.query("DELETE FROM usage_policies WHERE scope_id = $1", [scopeId]);
  await pool.query("UPDATE collection_schedules SET next_run_at = $1", [new Date(T0.getTime() + 6 * HOUR)]);
  await pool.query("UPDATE provider_allowances SET expires_at = $1", [T0]);
  const expired = await tick(new Date(T0.getTime() + 41 * HOUR));
  assert.equal(expired.planned.length, 0);
  assert.deepEqual([...new Set(expired.skipped.filter((item) => item.accountId === accountId).map((item) => item.reason))], ["BUDGET_PAUSED_EXPIRED"]);
  assert.equal(await jobs(), 4);
});

test("discovery runs one page per job, finishes a pass, restarts a stuck pass, and failing pages wait for the cadence", async (context) => {
  const { url, pool, scopeId, accountId } = await setup("irl_collect_discovery");
  context.after(() => pool.end());
  const boss = new PgBoss({ connectionString: url, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  context.after(() => boss.stop({ graceful: false }));
  const state = newState();
  state.pages = {
    start: { posts: [{ id: "a", publishedAt: new Date(T0.getTime() - HOUR), kind: "post" }, { id: "r", publishedAt: new Date(T0.getTime() - HOUR), kind: "reply" }], next: "p2" },
    p2: { posts: [{ id: "b", publishedAt: new Date(T0.getTime() - 2 * HOUR), kind: "post" }, { id: "u", publishedAt: null, kind: "post" }], next: null },
  };
  const registry = createCollectorRegistry([fixtureRuntime(state)], { allowFixtures: true, nodeEnv: "test" });
  const handlers = collectionHandlers({ pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock: () => new Date(state.now), callTimeoutMs: 200, leaseMarginMs: 1000 });
  const discover = async (now: Date) => {
    state.now = now;
    // Keep the other purposes out of the way: this test is about discovery.
    await pool.query("UPDATE collection_schedules SET next_run_at = '2100-01-01' WHERE account_id = $1 AND purpose <> 'DISCOVERY'", [accountId]);
    const result = await runSchedulerTick({ pool, boss, registry, paidCollectionEnabled: false, workerId: "scheduler:test", clock: () => now });
    await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED' WHERE kind <> 'DISCOVER_POSTS'");
    const job = result.planned.find((item) => item.purpose === "DISCOVERY");
    if (!job) return null;
    try {
      await handlers.DISCOVER_POSTS!({ operationId: job.operationId, scopeId, kind: "DISCOVER_POSTS", accountId, generation: 1 }, { retryCount: 3, retryLimit: 3, signal: new AbortController().signal });
    } finally {
      await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED' WHERE idempotency_key = $1", [job.operationId]);
    }
    return job;
  };
  const first = await discover(T0);
  assert.equal(first?.newPass, false);
  // A successful page pulls the rest of the pass forward: the next page is planned on the next tick.
  const second = await discover(new Date(T0.getTime() + 2 * 60_000));
  assert.equal(second?.newPass, false);
  const posts = await pool.query("SELECT external_post_id FROM posts WHERE account_id = $1 ORDER BY external_post_id", [accountId]);
  assert.deepEqual(posts.rows.map((row) => row.external_post_id), ["a", "b"]);
  const checkpoint = await pool.query("SELECT discovery_checkpoint FROM scope_accounts WHERE id = $1", [accountId]);
  assert.deepEqual(checkpoint.rows[0].discovery_checkpoint, { pass: 0, pageCursor: "p2", nextCursor: null, complete: true, pages: 2 });
  // Within the discovery cadence nothing is planned; after it, the scheduler starts a new pass from the top.
  assert.equal(await discover(new Date(T0.getTime() + HOUR)), null);
  const third = await discover(new Date(T0.getTime() + 5 * HOUR));
  assert.equal(third?.newPass, true);
  assert.deepEqual(state.calls.filter((call) => call.kind === "discovery").map((call) => call.cursor), [null, "p2", null]);
  const after = await pool.query("SELECT discovery_checkpoint FROM scope_accounts WHERE id = $1", [accountId]);
  assert.deepEqual(after.rows[0].discovery_checkpoint, { pass: 1, pageCursor: null, nextCursor: "p2", complete: false, pages: 1 });
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM posts WHERE account_id = $1", [accountId]), 2);

  // Page p2 now fails with a provider 400 (for example an expired cursor). A failing page waits for the
  // discovery cadence instead of retrying every minute, and after three failures the pass restarts.
  const seen = state.calls.filter((call) => call.kind === "discovery").length;
  state.failCursors.add("p2");
  let failures = 0;
  const failingAt = async (now: Date) => {
    try { return await discover(now); } catch { failures += 1; return "failed"; }
  };
  assert.equal(await failingAt(new Date(T0.getTime() + 5 * HOUR + 2 * 60_000)), "failed");
  assert.equal(await discover(new Date(T0.getTime() + 5 * HOUR + 10 * 60_000)), null);
  assert.equal(await failingAt(new Date(T0.getTime() + 9 * HOUR + 3 * 60_000)), "failed");
  assert.equal(await failingAt(new Date(T0.getTime() + 13 * HOUR + 4 * 60_000)), "failed");
  const restart = await discover(new Date(T0.getTime() + 17 * HOUR + 5 * 60_000));
  assert.equal(restart?.newPass, true);
  assert.equal(failures, 3);
  assert.deepEqual(state.calls.filter((call) => call.kind === "discovery").slice(seen).map((call) => call.cursor), ["p2", "p2", "p2", null]);
});

test("a real worker crash after dispatch is recovered once its lease expires, and the job collects once", async (context) => {
  const { url, pool, scopeId, accountId } = await setup("irl_collect_worker");
  context.after(() => pool.end());
  const boss = new PgBoss({ connectionString: url, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  context.after(() => boss.stop({ graceful: false }));
  const postId = await insertPost(pool, scopeId, accountId, "p1", new Date(Date.now() - HOUR));
  const state = newState();
  state.now = new Date();
  const registry = createCollectorRegistry([fixtureRuntime(state)], { allowFixtures: true, nodeEnv: "test" });
  const options = { pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock: () => new Date() };
  const now = new Date();
  const planned = await runSchedulerTick({ pool, boss, registry, paidCollectionEnabled: false, workerId: "scheduler:test", clock: () => now, jobExpireSeconds: 2 });
  const job = planned.planned.find((item) => item.purpose === "POST_METRICS")!;

  // The first worker hangs inside the provider call (its deadline is far away, as in a dead process) and is killed.
  state.next = () => new Promise(() => undefined);
  const first = await startCommandWorker(url, { handlers: collectionHandlers({ ...options, callTimeoutMs: 600_000 }) });
  // Also after a failure, or the worker keeps polling and the test process never ends. It stops only once.
  context.after(() => first.shutdown({ graceful: false }).catch(() => undefined));
  await waitFor(async () => state.calls.length === 1);
  await first.shutdown({ graceful: false });
  state.next = null;
  // While the dead attempt's lease is live, a redelivery backs off; once it lapses, the attempt is recorded as
  // UNCERTAIN (it may have been billed) and a fresh, admitted attempt collects.
  const second = await startCommandWorker(url, { handlers: collectionHandlers({ ...options, callTimeoutMs: 1500, leaseMarginMs: 1000 }) });
  context.after(() => second.shutdown());
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(state.calls.length, 1);
  await pool.query("UPDATE budget_reservations SET lease_until = now() - interval '1 second' WHERE operation_id = $1 AND state = 'PENDING'", [job.operationId]);
  await waitFor(async () => (await countRows(pool, "SELECT count(*)::int AS count FROM application_jobs WHERE idempotency_key = $1 AND state = 'SUCCEEDED'", [job.operationId])) === 1, 30000);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots WHERE post_id = $1", [postId]), 1);
  const attempts = await pool.query("SELECT budget_reservations.state, request_attempts.outcome FROM budget_reservations JOIN request_attempts ON request_attempts.id = budget_reservations.request_attempt_id WHERE operation_id = $1 ORDER BY attempt", [job.operationId]);
  assert.deepEqual(attempts.rows.map((row) => [row.state, row.outcome]), [["UNCERTAIN", "WORKER_RESTART"], ["CONFIRMED", "SUCCEEDED"]]);
  assert.equal(state.calls.length, 2);
});

test("stale-generation failures, unstorable responses, empty results and busy accounts are handled truthfully", async (context) => {
  const { pool, scopeId, accountId } = await setup("irl_collect_edges");
  context.after(() => pool.end());
  const state = newState();
  const registry = createCollectorRegistry([fixtureRuntime(state)], { allowFixtures: true, nodeEnv: "test" });
  const handlers = collectionHandlers({ pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock: () => new Date(state.now), callTimeoutMs: 200, leaseMarginMs: 1000 });
  const postId = await insertPost(pool, scopeId, accountId, "p1", new Date(T0.getTime() - HOUR));
  const command = (): JobCommand => ({ operationId: randomUUID(), scopeId, kind: "COLLECT_POST_METRICS", accountId, generation: 1 });
  const runState = async (operationId: string) => (await pool.query("SELECT state, failure_reason FROM collection_runs WHERE idempotency_key = $1", [`operation:${operationId}`])).rows[0];

  // A 401 for the old connection arrives after a reconnect: the reconnected account stays ACTIVE.
  state.next = async () => {
    await pool.query("UPDATE scope_accounts SET generation = 2 WHERE id = $1", [accountId]);
    throw new ProviderCallError(401);
  };
  await assert.rejects(handlers.COLLECT_POST_METRICS!(command(), jobContext()), (error: unknown) => error instanceof PermanentJobError);
  assert.equal((await pool.query("SELECT connection_status FROM scope_accounts WHERE id = $1", [accountId])).rows[0].connection_status, "ACTIVE");
  await pool.query("UPDATE scope_accounts SET generation = 1 WHERE id = $1", [accountId]);

  // A post-metrics result observed before publication is counted invalid and stores nothing.
  state.now = new Date(T0.getTime() + HOUR);
  state.next = async (request) => ({ observedAt: new Date(T0.getTime() - 2 * HOUR), reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@early`, metrics: [{ name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value: "1" }] })) });
  const early = command();
  await handlers.COLLECT_POST_METRICS!(early, jobContext());
  assert.deepEqual(await runState(early.operationId), { state: "SUCCEEDED", failure_reason: "PARTIAL" });
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), 0);
  // A discovery page that cannot be stored truthfully (a post published after it was observed) ends the run as
  // INVALID_RESPONSE: not RUNNING, not retried, nothing written.
  state.pages = { start: { posts: [{ id: "future", publishedAt: new Date(T0.getTime() + 2 * HOUR), kind: "post" }], next: null } };
  const invalid: JobCommand = { ...command(), kind: "DISCOVER_POSTS" };
  await assert.rejects(handlers.DISCOVER_POSTS!(invalid, jobContext()), (error: unknown) => error instanceof PermanentJobError);
  assert.deepEqual(await runState(invalid.operationId), { state: "FAILED", failure_reason: "INVALID_RESPONSE" });
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM posts WHERE external_post_id = 'future'"), 0);

  // A post returned with none of the requested fields is not an observation.
  state.now = new Date(T0.getTime() + 2 * HOUR);
  state.next = async (request) => ({ observedAt: new Date(state.now), reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@empty`, metrics: [] })) });
  const empty = command();
  await handlers.COLLECT_POST_METRICS!(empty, jobContext());
  assert.deepEqual(await runState(empty.operationId), { state: "SUCCEEDED", failure_reason: "PARTIAL" });
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots WHERE post_id = $1", [postId]), 0);
  state.next = null;

  // Another attempt in flight for the account (another worker or purpose) makes this one retry later, and the
  // final retry leaves the run FAILED rather than RUNNING.
  state.now = new Date(T0.getTime() + 3 * HOUR);
  await pool.query(
    `INSERT INTO budget_reservations (id, request_identity, scope_id, account_id, allowance_type, reserved_quantity, state, estimate_version, provider_allowance_id, purpose, operation_id, attempt, pricing_version, capability_version, lease_until, generation)
     SELECT gen_random_uuid(), 'other:1', $1, $2, 'provider', 1, 'PENDING', 1, id, 'ACCOUNT_METRICS', 'other', 1, pricing_version, 'fixture-read-complete', $3, 1 FROM provider_allowances`,
    [scopeId, accountId, new Date(state.now.getTime() + 60_000)],
  );
  const busy = command();
  await assert.rejects(handlers.COLLECT_POST_METRICS!(busy, jobContext()), (error: unknown) => error instanceof TransientJobError);
  await assert.rejects(handlers.COLLECT_POST_METRICS!(busy, { retryCount: 3, retryLimit: 3, signal: new AbortController().signal }), (error: unknown) => error instanceof TransientJobError);
  assert.deepEqual(await runState(busy.operationId), { state: "FAILED", failure_reason: "ACCOUNT_BUSY" });
  assert.equal(state.calls.length, 4);
});
