import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { FIXTURE_COLLECTORS, createCollectorRegistry, fixtureCollectorRuntime, fixtureReportRuntime } from "@ca/domain";
import { addManualObservation, createManualPost, createManualStub, createSession, createWorkspace, credentialKeyring, sessionCookie, storeOfficialCredential } from "@ca/identity";
import { requestAccountRefresh, requestReport, runSchedulerTick, startQueueSender, type QueueSender } from "@ca/queue";

// P08.S01.T02: real processes are killed and started again, and the database is cut off and comes back. The built
// API and worker are the production ones; collection uses a worker process with a fixture provider. The processes
// reach PostgreSQL through a relay, so an outage closes and refuses connections as a restart does, for them only.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_api_restart";
const directUrl = new URL(adminUrl);
directUrl.pathname = `/${databaseName}`;
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "irl-restart-"));
const modeFile = join(directory, "mode"), callsFile = join(directory, "calls");
const encryptionKey = Buffer.alloc(32, 9).toString("base64");
const secrets = [encryptionKey, "session-secret-".padEnd(40, "z"), "fixture-access-secret", "fixture-refresh-secret", "google-fixture-secret", new URL(adminUrl).password];

let pool: pg.Pool, sender: QueueSender, relayUrl = "", cookie = "";
let ownerId = "", scopeId = "", manualPostId = "";
const children: Array<{ child: ChildProcess; output: () => string }> = [];
const sockets = new Set<net.Socket>();
// Below the range outgoing connections use, and apart from the browser journeys' ports.
const relayPort = 3971, apiPort = 3972;
let relay: net.Server;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  for (const started = Date.now(); Date.now() - started < timeoutMs;) { if (await check()) return; await wait(100); }
  throw new Error(`timed out: ${what}\n${children.map((item) => item.output()).join("\n").slice(-3000)}`);
}
async function connectDatabase(): Promise<void> {
  relay = net.createServer((socket) => {
    const upstream = net.connect(Number(directUrl.port || 5432), directUrl.hostname);
    for (const side of [socket, upstream]) { sockets.add(side); side.on("error", () => undefined); side.on("close", () => { sockets.delete(side); socket.destroy(); upstream.destroy(); }); }
    socket.pipe(upstream).pipe(socket);
  });
  await new Promise<void>((resolve, reject) => { relay.once("error", reject); relay.listen(relayPort, "127.0.0.1", resolve); });
}
async function cutDatabase(): Promise<void> {
  const closed = new Promise((resolve) => relay.close(resolve));
  for (const socket of sockets) socket.destroy();
  await closed;
}
const environment = () => ({
  PATH: process.env.PATH ?? "", NODE_ENV: "production", PORT: String(apiPort), DATABASE_URL: relayUrl, APP_BASE_URL: "https://irl.example", API_BASE_URL: "http://127.0.0.1:3001", INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z",
  SESSION_SECRET: secrets[1]!, CREDENTIAL_ENCRYPTION_KEY: encryptionKey, CREDENTIAL_ENCRYPTION_KEY_ID: "fixture",
  GOOGLE_CLIENT_ID: "fixture-client", GOOGLE_CLIENT_SECRET: "google-fixture-secret", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
});
function start(script: string, extra: Record<string, string> = {}) {
  let output = "";
  const child = spawn(process.execPath, [join(root, script)], { cwd: directory, env: { ...environment(), ...extra } });
  child.stdout.on("data", (chunk) => { output += String(chunk); });
  child.stderr.on("data", (chunk) => { output += String(chunk); });
  const item = { child, output: () => output, ready: () => until(`${script} is ready`, async () => { assert.equal(child.exitCode, null, output); return / ready\n/.test(output); }) };
  children.push(item);
  return item;
}
const startWorker = async () => { const item = start("apps/worker/dist/main.js"); await item.ready(); return item; };
const startCollector = async () => { const item = start("apps/api/dist-test/test/fixture/collection-worker.js", { NODE_ENV: "test", FIXTURE_MODE_FILE: modeFile, FIXTURE_CALLS_FILE: callsFile }); await item.ready(); return item; };
const startApi = async () => { const item = start("apps/api/dist/main.js"); await until("the API answers", async () => { assert.equal(item.child.exitCode, null, item.output()); return (await send("/health")).status === 200; }); return item; };
async function end(child: ChildProcess, signal: NodeJS.Signals): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  child.kill(signal);
  return ended;
}
async function send(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/v1${path}`, { headers: { cookie } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  } catch { return { status: 0, body: {} }; }
}
const count = async (sql: string, values: unknown[] = []) => (await pool.query<{ count: number }>(sql, values)).rows[0]!.count;
const calls = () => { try { return readFileSync(callsFile, "utf8").split("\n").filter(Boolean); } catch { return []; } };
const setMode = (mode: string) => writeFileSync(modeFile, mode);

before(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: directUrl.toString() }, stdio: "pipe" });
  await connectDatabase();
  const url = new URL(directUrl); url.hostname = "127.0.0.1"; url.port = String(relayPort); relayUrl = url.toString();
  pool = new pg.Pool({ connectionString: directUrl.toString(), max: 5 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00Z')");
  ownerId = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'restart', 'restart@example.com', 'example.com')", [ownerId]);
  scopeId = (await createWorkspace(pool, { ownerUserId: ownerId, name: "Restart" })).scopeId;
  const { accountId } = await createManualStub(pool, { actorUserId: ownerId, scopeId, platform: "x", displayHandle: "manual" });
  manualPostId = (await createManualPost(pool, { actorUserId: ownerId, scopeId, accountId, dedupKey: "one", publishedAt: "2026-06-01T00:00:00.000Z" })).postId;
  await addManualObservation(pool, { actorUserId: ownerId, scopeId, accountId, postId: manualPostId, observedAt: "2026-06-01T04:00:00.000Z", collectedAt: "2026-06-01T04:00:00.000Z", observationKey: "reading", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "12" }] } as Parameters<typeof addManualObservation>[1]);
  await pool.query("INSERT INTO ai_rate_cards (id, provider, model, version, currency, input_micros_per_million_tokens, output_micros_per_million_tokens, valid_until) VALUES ($1, 'claude', 'model-a', 'p1', 'USD', 5000000, 25000000, '2999-01-01T00:00:00Z')", [randomUUID()]);
  await pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version) VALUES ($1, '[]', '1 minutes', 100, 100, 100, 10000000, 5, 100000000, 'p1', 1)", [randomUUID()]);
  const client = await pool.connect();
  try { cookie = sessionCookie((await createSession(client, { userId: ownerId, authenticationDomain: "example.com" })).token, false).split(";")[0]!; } finally { client.release(); }
  sender = await startQueueSender(directUrl.toString());
});
after(async () => {
  for (const { child } of children) await end(child, "SIGKILL");
  await sender?.stop();
  await cutDatabase();
  await pool?.end();
  rmSync(directory, { recursive: true, force: true });
});

test("the API and worker outlive a database outage, say so, and recover without a restart; both start again after a kill", async (context) => {
  let api = await startApi();
  const worker = await startWorker();
  context.after(() => end(worker.child, "SIGKILL"));
  const analytics = `/scopes/${scopeId}/posts/${manualPostId}/analytics`;
  const before = await send(analytics);
  assert.deepEqual([before.status, before.body.value], [200, "12"]);
  assert.equal((await send("/ready")).status, 200);

  await cutDatabase();
  await wait(1500);
  const during = await send(analytics);
  assert.deepEqual([during.status, during.body.code], [503, "SERVICE_UNAVAILABLE"]);
  const unready = await send("/ready");
  assert.deepEqual([unready.status, unready.body.database, unready.body.code], [503, false, "SERVICE_UNAVAILABLE"]);
  assert.equal((await send("/health")).status, 200);
  assert.deepEqual([api.child.exitCode, worker.child.exitCode], [null, null]);

  // Work accepted while the worker is cut off waits, and runs once afterwards. AI is off, so it ends as "AI off".
  const runtime = fixtureReportRuntime({ provider: "claude", model: "model-a", respond: async () => ({ delivery: "NOT_SENT" }) });
  const { requestId } = await requestReport(pool, sender.boss, { actorUserId: ownerId, scopeId, subject: { type: "post", postId: manualPostId }, requestIdentity: "during-outage", runtime });
  await connectDatabase();
  await until("the API recovers", async () => (await send(analytics)).status === 200);
  await until("the worker recovers", async () => (await count("SELECT count(*)::int AS count FROM report_requests WHERE id = $1 AND state = 'FAILED' AND failure_code = 'AI_OFF'", [requestId])) === 1);
  assert.deepEqual([api.child.exitCode, worker.child.exitCode], [null, null]);

  await end(api.child, "SIGKILL");
  api = await startApi();
  const again = await send(analytics);
  // Only the time of asking differs.
  assert.deepEqual({ ...again.body, asOf: null, knowledgeCutoffAt: null }, { ...before.body, asOf: null, knowledgeCutoffAt: null });
  await end(worker.child, "SIGKILL");
  const second = await startWorker();
  assert.equal(await end(second.child, "SIGTERM"), 0);
  assert.equal(await count("SELECT count(*)::int AS count FROM post_snapshots WHERE scope_id = $1", [scopeId]), 1);
  assert.equal(await count("SELECT count(*)::int AS count FROM budget_reservations WHERE state <> 'RELEASED'"), 0);
});

test("a killed collector, an outage while the provider answers, throttling, a refused grant and used-up credit stay truthful", async () => {
  const keyring = credentialKeyring({ activeKeyId: "fixture", activeKey: encryptionKey, previousKeys: null });
  const allowance = randomUUID();
  await pool.query("INSERT INTO provider_allowances (id, provider, funding, total_units, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', 7, 'fixture-pricing-1', 'OPERATOR')", [allowance]);
  // The scheduler only plans here, so its own collector is never called.
  const registry = createCollectorRegistry([fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS.find((item) => item.capabilityVersion === "fixture-read-complete")! })], { allowFixtures: true, nodeEnv: "test" });
  const connect = async () => {
    const accountId = randomUUID(), profileId = randomUUID(), postId = randomUUID();
    await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x', $2, 'user', now())", [profileId, accountId]);
    await pool.query("INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, $3, 'x', 'VERIFIED', 'ACTIVE', '2026-01-01T00:00:00Z')", [accountId, scopeId, profileId]);
    await storeOfficialCredential(pool, { actorUserId: ownerId, scopeId, accountId, accessToken: "fixture-access-secret", refreshToken: "fixture-refresh-secret", keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" });
    await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, $4, now() - interval '1 hour', now(), 'OFFICIAL_API')", [postId, scopeId, accountId, postId]);
    // Only post counts are due; the other purposes wait.
    await pool.query("INSERT INTO collection_schedules (account_id, scope_id, purpose, next_run_at) SELECT $1, $2, purpose, CASE purpose WHEN 'POST_METRICS' THEN now() ELSE now() + interval '1 day' END FROM unnest(ARRAY['DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS']) AS purpose", [accountId, scopeId]);
    return { accountId, postId };
  };
  const plan = async (accountId: string, expiry = 30) => {
    await pool.query("UPDATE collection_schedules SET next_run_at = now() - interval '1 second' WHERE account_id = $1 AND purpose = 'POST_METRICS'", [accountId]);
    return runSchedulerTick({ pool, boss: sender.boss, registry, paidCollectionEnabled: false, workerId: "scheduler:test", jobExpireSeconds: expiry });
  };
  const run = async (accountId: string) => (await pool.query<{ state: string; failure_reason: string | null }>("SELECT state, failure_reason FROM collection_runs WHERE account_id = $1", [accountId])).rows.map((row) => `${row.state}:${row.failure_reason}`);
  const attempts = async (accountId: string) => (await pool.query<{ state: string }>("SELECT state FROM budget_reservations WHERE account_id = $1 ORDER BY attempt", [accountId])).rows.map((row) => row.state);
  const stored = (postId: string) => count("SELECT count(*)::int AS count FROM post_snapshots WHERE post_id = $1", [postId]);
  const refresh = (accountId: string) => requestAccountRefresh(pool, sender.boss, { actorUserId: ownerId, scopeId, accountId, requestIdentity: randomUUID(), registry, paidCollectionEnabled: false });

  // Killed inside a call: the attempt may have been charged, so it stays counted; a new one collects once.
  const killed = await connect();
  setMode("hold");
  let worker = await startCollector();
  assert.equal((await plan(killed.accountId, 3)).planned.length, 1);
  await until("the call is made", async () => calls().length === 1);
  await end(worker.child, "SIGKILL");
  setMode("ok");
  await pool.query("UPDATE budget_reservations SET lease_until = now() - interval '1 second' WHERE account_id = $1", [killed.accountId]);
  // The queue hands a dead worker's job out again after its expiry: 3 s and a check every second here, 300 s and a
  // check every minute in production.
  worker = await startCollector();
  await until("the job is collected again", async () => (await stored(killed.postId)) === 1);
  await until("the run is finished", async () => (await run(killed.accountId))[0]!.startsWith("SUCCEEDED"));
  assert.deepEqual(await attempts(killed.accountId), ["UNCERTAIN", "CONFIRMED"]);

  // The database goes away while the provider answers: the answer is kept in the process and stored once.
  const cut = await connect();
  setMode("cut");
  await plan(cut.accountId);
  await until("the call is made", async () => calls().at(-1) === "cut");
  await cutDatabase();
  setMode("ok");
  await wait(1500);
  assert.equal(await stored(cut.postId), 0);
  await connectDatabase();
  await until("the answer is stored", async () => (await stored(cut.postId)) === 1);
  assert.equal(worker.child.exitCode, null);
  assert.deepEqual(await attempts(cut.accountId), ["CONFIRMED"]);
  assert.equal(calls().length, 3);

  // The provider asks for a pause while the database is away: the pause is still kept.
  const paused = await connect();
  setMode("cut");
  await plan(paused.accountId);
  await until("the call is made", async () => calls().at(-1) === "cut" && calls().length === 4);
  await cutDatabase();
  setMode("throttle");
  await wait(1200);
  await connectDatabase();
  await until("the pause is recorded", async () => (await count("SELECT count(*)::int AS count FROM scope_accounts WHERE id = $1 AND collection_not_before > now()", [paused.accountId])) === 1);
  assert.deepEqual(await attempts(paused.accountId), ["RELEASED"]);

  // Throttled: held until the provider's time, nothing stored, nothing planned meanwhile.
  const throttled = await connect();
  setMode("throttle");
  await plan(throttled.accountId);
  await until("the throttle is recorded", async () => (await run(throttled.accountId))[0] === "FAILED:THROTTLE");
  await until("the job has ended", async () => (await count("SELECT count(*)::int AS count FROM application_jobs WHERE state IN ('PENDING', 'RUNNING')")) === 0);
  setMode("ok");
  assert.deepEqual((await plan(throttled.accountId)).skipped.map((item) => item.reason), ["RATE_LIMITED"]);
  await assert.rejects(refresh(throttled.accountId), { code: "PROVIDER_RATE_LIMITED" });

  // The provider refuses the grant: the account asks to be reconnected and is left alone.
  const revoked = await connect();
  setMode("revoked");
  await plan(revoked.accountId);
  await until("the refusal is recorded", async () => (await count("SELECT count(*)::int AS count FROM scope_accounts WHERE id = $1 AND connection_status = 'REAUTH_REQUIRED'", [revoked.accountId])) === 1);
  setMode("ok");
  assert.deepEqual((await plan(revoked.accountId)).skipped.map((item) => item.reason), ["DISABLED"]);
  await assert.rejects(refresh(revoked.accountId), { code: "REAUTH_REQUIRED" });

  // An unknown failure whose text carries a token: counted as possibly charged, and the text goes nowhere.
  const leaking = await connect();
  setMode("leak");
  await plan(leaking.accountId);
  await until("the failure is recorded", async () => (await run(leaking.accountId))[0] === "FAILED:TIMEOUT");
  setMode("ok");
  await until("the retry stores one reading", async () => (await stored(leaking.postId)) === 1);
  assert.equal((await attempts(leaking.accountId)).at(-1), "CONFIRMED");
  assert.ok((await attempts(leaking.accountId)).slice(0, -1).every((state) => state === "UNCERTAIN"));

  // Used-up credit: the exact number spent is what was admitted, and then no call and no other source.
  const usedUnits = await count("SELECT COALESCE(sum(reserved_quantity), 0)::int AS count FROM budget_reservations WHERE allowance_type = 'provider' AND state IN ('CONFIRMED', 'UNCERTAIN', 'PENDING')");
  await pool.query("UPDATE provider_allowances SET total_units = $2 WHERE id = $1", [allowance, usedUnits]);
  const exhausted = await connect();
  const before = calls().length;
  assert.deepEqual((await plan(exhausted.accountId)).skipped.map((item) => item.reason), ["BUDGET_PAUSED_EXHAUSTED"]);
  await assert.rejects(refresh(exhausted.accountId), { code: "BUDGET_EXHAUSTED" });
  await wait(700);
  assert.equal(calls().length, before);
  assert.equal(await stored(exhausted.postId), 0);
  assert.equal(await stored(throttled.postId) + await stored(revoked.postId), 0);

  // The API reports each of these states, and no output or stored job holds a secret.
  const status = await send(`/scopes/${scopeId}/collection-status`);
  const accounts = status.body.accounts as Array<{ accountId: string; heldUntil: string | null; purposes: Array<{ purpose: string; lastOutcome: string; lastFailureReason: string; lastPlanOutcome: string }> }>;
  const of = (accountId: string) => { const account = accounts.find((item) => item.accountId === accountId)!; return { ...account.purposes.find((item) => item.purpose === "POST_METRICS")!, held: account.heldUntil !== null }; };
  assert.deepEqual([of(throttled.accountId).lastFailureReason, of(throttled.accountId).held], ["THROTTLE", true]);
  assert.equal(of(revoked.accountId).lastFailureReason, "PERMISSION");
  assert.equal(of(exhausted.accountId).lastPlanOutcome, "BUDGET_PAUSED_EXHAUSTED");
  assert.equal(of(killed.accountId).lastOutcome, "SUCCEEDED");
  assert.equal((status.body.allowance as Record<string, string>).x, "EXHAUSTED");
  assert.equal(await count("SELECT count(*)::int AS count FROM post_snapshots WHERE source_kind = 'OFFICIAL_API'"), 3);
  // The operator's diagnosis queries, as printed in the runbook.
  const runbook = readFileSync(join(root, "docs/SECURITY_AND_OPERATIONS.md"), "utf8");
  const step = (name: string) => pool.query(new RegExp(`~~~sql\\n-- runbook:${name}\\n([\\s\\S]*?)~~~`).exec(runbook)![1]!);
  assert.deepEqual((await step("waiting-work")).rows, []);
  assert.deepEqual((await step("recent-failures")).rows.map((row) => row.failure_reason).sort(), ["PERMISSION", "THROTTLE"]);
  const recorded = JSON.stringify([(await pool.query("SELECT data, output FROM pgboss.job")).rows, (await pool.query("SELECT * FROM audit_events")).rows, (await pool.query("SELECT * FROM collection_runs")).rows, status.body]);
  for (const text of [recorded, ...children.map((item) => item.output())]) for (const secret of secrets) assert.equal(text.includes(secret), false);
});
