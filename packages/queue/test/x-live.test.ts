import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { ProviderNotSentError, createCollectorRegistry, fixtureXCollector, fixtureXIdentity, type XTransport } from "@ca/domain";
import { beginOAuthAttempt, collectionStatus, countLostCalls, createManualPost, createManualStub, decideAccountReview, disconnectVerifiedAccount, listAccountHealth, listAccountReviews, lostProviderCalls, providerAllowanceState, saveXLogin, verifySavedLogin } from "@ca/identity";
import { collectionHandlers, requestAccountRefresh, runSchedulerTick, startQueueSender, xSessions, type JobCommand, type JobKind, type QueueSender } from "../src/index.js";
import { countRows, freshDatabase, insertUser, insertWorkspace, waitFor } from "./helpers.js";
import { FIXTURE_KEY, fixtureKeyring } from "./scope-fixture.js";

// The whole live X path on recorded shapes and an injected transport (decision 0023). Nothing is sent to X.
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const runbook = readFileSync(join(root, "docs/SECURITY_AND_OPERATIONS.md"), "utf8");
function step(name: string, values: Record<string, string | number> = {}): string {
  const block = new RegExp(`~~~sql\\n-- runbook:${name}\\n([\\s\\S]*?)~~~`).exec(runbook)?.[1];
  assert.ok(block, `the runbook has no ${name} step`);
  return block.replace(/:'(\w+)'|(?<!:):(\w+)/g, (_, text: string | undefined, plain: string | undefined) => text ? `'${values[text]}'` : String(values[plain!]));
}
const HOUR = 3_600_000;
const code = (expected: string) => (error: unknown) => error instanceof ContractError && error.code === expected;
const directory = mkdtempSync(join(tmpdir(), "irl-x-live-"));

let url = "", pool: pg.Pool, sender: QueueSender, owner = "", member = "", scopeId = "";
/** Every request that would have gone to X, with the token it carried. */
let sent: Array<{ path: string; token: string }> = [];
let refreshes: string[] = [];
let offset = 0;
const clock = () => new Date(Date.now() + offset);
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };
/** Which profile each token belongs to, as X would know it. */
const owns = (token: string) => /profile-(\d+)/.exec(token)![1]!;
const posts = (id: string, likes: number): Answer => ({ body: { data: [1, 2].map((item) => ({ id: `${id}0${item}`, author_id: id, created_at: new Date(Date.now() - item * HOUR).toISOString(), public_metrics: { like_count: likes, reply_count: 0, retweet_count: 1 } })), meta: { result_count: 2, next_token: "older" } }, headers: { "x-request-id": "0123456789abcdef" } });
let likes = 5;
let respond: (path: string, token: string) => Answer | Promise<Answer> = () => ({});
const normal = (path: string, token: string): Answer => path === "/2/users/me" ? { body: { data: { id: owns(token), username: `u${owns(token)}`, name: "Someone", public_metrics: { followers_count: 10, following_count: 0, tweet_count: 3 } } } } : posts(owns(token), likes);
const transport: XTransport = async (request) => {
  const path = new URL(request.url).pathname;
  sent.push({ path, token: request.accessToken });
  const answer = await respond(path, request.accessToken);
  return { status: answer.status ?? 200, headers: new Headers(answer.headers), body: answer.body === undefined ? "" : JSON.stringify(answer.body) };
};
let refreshAnswer: () => Response | Promise<Response> = () => new Response();
const tokenEndpoint = (async (address: string, init: RequestInit) => {
  assert.equal(String(address), "https://api.x.com/2/oauth2/token");
  const body = new URLSearchParams(String(init.body));
  assert.deepEqual([...body.keys()], ["grant_type", "refresh_token"]);
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(init.redirect, "error");
  refreshes.push(body.get("refresh_token")!);
  return refreshAnswer();
}) as unknown as typeof fetch;
const tokens = (id: string, generation: number) => new Response(JSON.stringify({ token_type: "bearer", expires_in: 7200, access_token: `access-${generation}-profile-${id}`, refresh_token: `renew-${generation}-profile-${id}`, scope: "tweet.read users.read offline.access" }));

const adapter = fixtureXIdentity(transport);
const registry = createCollectorRegistry([fixtureXCollector(transport, { now: clock })], { allowFixtures: true, nodeEnv: "test" });
const options = () => ({ pool, registry, paidCollectionEnabled: false, workerId: "worker:test", clock, callTimeoutMs: 400, leaseMarginMs: 1000, openSession: xSessions({ pool, keyring: fixtureKeyring(), clientId: "client", clientSecret: "secret", workerId: "worker:test", now: clock, fetchImpl: tokenEndpoint }) });
const job = () => ({ retryCount: 0, retryLimit: 3, signal: new AbortController().signal });

async function connect(accountId: string, profile: string): Promise<void> {
  const sessionId = randomUUID();
  const started = await beginOAuthAttempt(pool, { actorUserId: owner, sessionId, scopeId, provider: "x", intendedAccountId: accountId, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey: FIXTURE_KEY });
  await saveXLogin(pool, { state: started.state, code: "code", actorUserId: owner, sessionId, clientId: "client", clientSecret: "secret", redirectUri: "http://localhost/callback", keyring: fixtureKeyring(), fetchImpl: (async () => tokens(profile, 1)) as typeof fetch });
}
const stub = async (profile: string) => { const { accountId } = await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "mine" }); await connect(accountId, profile); return accountId; };
const verify = (accountId: string, matched: Array<{ postId: string; externalPostId: string }> = [], actorUserId = owner) => verifySavedLogin(pool, { actorUserId, scopeId, accountId, keyring: fixtureKeyring(), adapter, posts: matched });
const health = async (accountId: string) => (await listAccountHealth(pool, { actorUserId: owner, scopeId })).find((item) => item.accountId === accountId)!;
const collect = async (accountId: string, kind: JobKind, extra: Partial<JobCommand> = {}) => {
  const { generation } = (await pool.query("SELECT generation FROM scope_accounts WHERE id = $1", [accountId])).rows[0];
  const command: JobCommand = { operationId: randomUUID(), scopeId, kind, accountId, generation, ...extra };
  await collectionHandlers(options())[kind]!(command, job());
  return command;
};
const lastFailure = async (accountId: string) => (await pool.query("SELECT failure_reason FROM collection_runs WHERE account_id = $1 AND started_at IS NOT NULL ORDER BY created_at DESC, started_at DESC LIMIT 1", [accountId])).rows[0].failure_reason;
const used = () => countRows(pool, "SELECT COALESCE(sum(reserved_quantity), 0)::int AS count FROM budget_reservations WHERE allowance_type = 'provider' AND state <> 'RELEASED'");
async function allow(units = 140): Promise<void> {
  await pool.query(step("x-allowance", { units, expires_at: "2999-01-01T00:00:00Z" }));
  await pool.query(step("x-limits", { units }));
}

before(async () => {
  ({ url, pool } = await freshDatabase("irl_x_live"));
  await pool.query("UPDATE installation_config SET deployment_cutoff_at = '2026-01-01T00:00:00Z'");
  sender = await startQueueSender(url);
});
after(async () => { await sender?.stop(); await pool?.end(); rmSync(directory, { recursive: true, force: true }); });
beforeEach(async () => {
  // Each test has its own people, scope, limits and allowance.
  await pool.query("TRUNCATE users, scopes, social_profiles, usage_policies, provider_allowances CASCADE");
  await pool.query("DELETE FROM pgboss.job");
  owner = await insertUser(pool, `owner-${randomUUID()}`); member = await insertUser(pool, `member-${randomUUID()}`);
  scopeId = await insertWorkspace(pool, [{ userId: owner, role: "OWNER" }, { userId: member, role: "MEMBER" }]);
  sent = []; refreshes = []; offset = 0; likes = 5; respond = normal;
});

test("from a saved login to two dated readings: four reads, one token renewal, 70 units, then nothing more", async () => {
  await allow(70);
  const accountId = await stub("42");
  assert.deepEqual([(await health(accountId)).loginPending, sent.length], [true, 0]);
  await assert.rejects(verify(accountId, [], member), code("INSUFFICIENT_ROLE"));
  assert.equal(sent.length, 0);
  assert.equal((await verify(accountId)).outcome, "upgraded");
  const verified = await health(accountId);
  assert.deepEqual([verified.identityStatus, verified.connectionStatus, verified.loginPending, verified.displayHandle, verified.lastCollectedAt], ["VERIFIED", "ACTIVE", false, "u42", null]);
  await assert.rejects(verify(accountId), code("CONFLICT"));

  const tick = async () => {
    const result = await runSchedulerTick({ ...options(), boss: sender.boss });
    for (const item of result.planned) {
      const command = (await pool.query<{ data: JobCommand }>("SELECT data FROM pgboss.job WHERE data ->> 'operationId' = $1", [item.operationId])).rows[0]!.data;
      await collectionHandlers(options())[command.kind]!(command, job()).catch(() => undefined);
      await pool.query("UPDATE application_jobs SET state = 'SUCCEEDED' WHERE idempotency_key = $1", [item.operationId]);
    }
    return result;
  };
  const first = await tick();
  assert.deepEqual([first.planned.map((item) => item.purpose), first.skipped.map((item) => item.reason).sort()], [["DISCOVERY"], ["ACCOUNT_BUSY", "WITH_DISCOVERY"]]);
  offset = 2 * 60_000;
  assert.deepEqual((await tick()).planned.map((item) => item.purpose), ["ACCOUNT_METRICS"]);
  assert.deepEqual([refreshes, await used()], [[], 45]);
  offset = HOUR;
  assert.deepEqual((await tick()).planned, []);
  // Four hours later the access token has ended: it is renewed once, and the same posts are read again.
  offset = 4 * HOUR + 5 * 60_000; likes = 8;
  refreshAnswer = () => tokens("42", 2);
  assert.deepEqual((await tick()).planned.map((item) => item.purpose), ["DISCOVERY"]);
  assert.deepEqual(refreshes, ["renew-1-profile-42"]);
  assert.deepEqual(sent.map((item) => [item.path, item.token]), [["/2/users/me", "access-1-profile-42"], ["/2/users/42/tweets", "access-1-profile-42"], ["/2/users/me", "access-1-profile-42"], ["/2/users/42/tweets", "access-2-profile-42"]]);
  const readings = await pool.query("SELECT external_post_id, array_agg(likes::text ORDER BY observed_at) AS likes, count(DISTINCT observed_at)::int AS times, bool_and(impressions IS NULL) AS no_impressions, max(metric_metadata -> 'impressions' ->> 'availability') AS why, max(source_version) AS source FROM post_snapshots JOIN posts ON posts.id = post_id GROUP BY 1 ORDER BY 1");
  assert.deepEqual(readings.rows, ["4201", "4202"].map((id) => ({ external_post_id: id, likes: ["5", "8"], times: 2, no_impressions: true, why: "NOT_RETURNED", source: "x-oauth-pkce-v1" })));
  assert.equal(await used(), 70);
  // The end of the test: planned work asks nothing, and says why.
  offset = 9 * HOUR;
  await tick();
  assert.deepEqual([sent.length, refreshes.length, await used()], [4, 1, 70]);
  const status = (await collectionStatus(pool, { actorUserId: owner, scopeId }))[0]!;
  assert.equal(status.purposes.find((item) => item.purpose === "DISCOVERY")!.lastPlanOutcome, "BUDGET_PAUSED_EXHAUSTED");
  // Evidence for the operator, without a token anywhere outside the ciphertext.
  const usage = (await pool.query(step("x-usage"))).rows;
  assert.deepEqual(usage.map((row) => [row.purpose, row.state, Number(row.units), row.x_request_id]), [["IDENTITY", "CONFIRMED", 10, null], ["DISCOVERY", "CONFIRMED", 25, "0123456789abcdef"], ["ACCOUNT_METRICS", "CONFIRMED", 10, null], ["DISCOVERY", "CONFIRMED", 25, "0123456789abcdef"]]);
  for (const table of ["collection_runs", "request_attempts", "audit_events", "application_jobs", "usage_ledger_entries", "credentials", "account_identity_evidence"]) assert.equal(await countRows(pool, `SELECT count(*)::int AS count FROM ${table} t WHERE t::text ~ 'access-[12]-|renew-[12]-'`), 0, table);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM pgboss.job WHERE data::text ~ 'access-|renew-'"), 0);
});

test("nothing is asked without a free, dated, recharge-checked allowance and a limit, and the code's own ceiling holds", async () => {
  const accountId = await stub("42");
  const refused = async (label: string) => { await assert.rejects(verify(accountId), code("BUDGET_EXHAUSTED"), label); assert.equal(sent.length, 0, label); };
  await refused("nothing recorded");
  await pool.query(step("x-limits", { units: 70 }));
  await refused("no allowance");
  for (const change of ["funding = 'PREPAID'", "expires_at = NULL", "expires_at = now() - interval '1 second'", "recharge_off_checked_at = NULL", "recharge_off_checked_at = now() + interval '1 day'", "disabled_at = now()", "total_units = 9"]) {
    await pool.query("DELETE FROM provider_allowances");
    await pool.query(step("x-allowance", { units: 70, expires_at: "2999-01-01T00:00:00Z" }));
    await pool.query(`UPDATE provider_allowances SET ${change}`);
    await refused(change);
  }
  await pool.query("DELETE FROM provider_allowances");
  await pool.query(step("x-allowance", { units: 100_000, expires_at: "2999-01-01T00:00:00Z" }));
  await pool.query(step("x-limits", { units: 0 }));
  await refused("zero limit");
  // A limit far above the test is read as 140, and paid collection makes no difference.
  await pool.query(step("x-limits", { units: 100_000 }));
  await verify(accountId);
  for (let index = 0; index < 7; index += 1) {
    offset += 5 * HOUR; refreshAnswer = () => tokens("42", index + 2);
    await collect(accountId, "COLLECT_ACCOUNT_METRICS").catch(() => undefined);
    await pool.query("UPDATE scope_accounts SET discovery_checkpoint = NULL");
    await collectionHandlers({ ...options(), paidCollectionEnabled: true }).DISCOVER_POSTS!({ operationId: randomUUID(), scopeId, kind: "DISCOVER_POSTS", accountId, generation: 1 + 1 }, job()).catch(() => undefined);
  }
  assert.ok(await used() <= 140 && await used() > 130, String(await used()));
  // A login whose end is unknown or past is refused before anything is asked.
  const old = await stub("43");
  await pool.query("UPDATE credentials SET expires_at = NULL WHERE account_id = $1", [old]);
  const before = sent.length;
  await assert.rejects(verify(old), code("REAUTH_REQUIRED"));
  assert.equal(sent.length, before);
});

test("payment, lost answers, throttling, refusals and foreign answers each stop in their own way", async () => {
  await allow();
  const accountId = await stub("42");
  await verify(accountId);
  const discover = async () => { await pool.query("UPDATE scope_accounts SET discovery_checkpoint = NULL WHERE id = $1", [accountId]); return collect(accountId, "DISCOVER_POSTS"); };
  const calls = async (answer: typeof respond) => { respond = answer; const before = sent.length; await assert.rejects(discover()); return sent.length - before; };
  const snapshots = () => countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots");

  // No connection: nothing counts, and the next try may go out.
  assert.equal(await calls(() => { throw new ProviderNotSentError(); }), 1);
  assert.deepEqual([await used(), await lastFailure(accountId), await lostProviderCalls(pool, { provider: "x" })], [10, "NOT_SENT", 0]);
  // Throttled until the time X named; the request after it is refused here.
  assert.equal(await calls(() => ({ status: 429, headers: { "x-rate-limit-reset": String(Math.floor(clock().getTime() / 1000) + 600) } })), 1);
  assert.equal(await calls(normal), 0);
  assert.deepEqual([await used(), await lastFailure(accountId)], [10, "PROVIDER_RATE_LIMITED"]);
  await pool.query("UPDATE scope_accounts SET collection_not_before = NULL");
  // The last request of the window: the answer is kept and the account waits.
  respond = (path, token) => ({ ...normal(path, token), headers: { "x-rate-limit-remaining": "0", "x-rate-limit-reset": String(Math.floor(clock().getTime() / 1000) + 60) } });
  await discover();
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM scope_accounts WHERE collection_not_before > now()"), 1);
  await pool.query("UPDATE scope_accounts SET collection_not_before = NULL");
  assert.deepEqual([await snapshots(), await used()], [2, 35]);

  // A lost answer counts in full and is not repeated by anybody, in any scope, until the operator counted it.
  assert.equal(await calls(() => new Promise(() => undefined)), 1);
  assert.deepEqual([await used(), await lastFailure(accountId)], [60, "TIMEOUT"]);
  assert.equal(await calls(normal), 0);
  assert.equal(await lastFailure(accountId), "USAGE_UNCERTAIN");
  const other = await stub("77");
  await assert.rejects(verify(other), code("BUDGET_EXHAUSTED"));
  assert.deepEqual([await countLostCalls(pool, { provider: "x" }), await used(), await lostProviderCalls(pool, { provider: "x" })], [{ counted: 1 }, 60, 0]);
  assert.equal(await calls(() => ({ status: 503 })), 1);
  assert.equal(await lostProviderCalls(pool, { provider: "x" }), 1);
  await countLostCalls(pool, { provider: "x" });

  // An answer about somebody else stores nothing, counts, and asks for a new connection.
  const before = await snapshots();
  assert.equal(await calls(() => posts("99", 1000)), 1);
  assert.deepEqual([await snapshots(), await lastFailure(accountId), (await health(accountId)).connectionStatus, await used()], [before, "WRONG_ACCOUNT", "REAUTH_REQUIRED", 110]);
  await pool.query("UPDATE scope_accounts SET connection_status = 'ACTIVE' WHERE id = $1", [accountId]);
  assert.equal(await calls(() => ({ status: 401 })), 1);
  assert.deepEqual([(await health(accountId)).connectionStatus, await used()], ["REAUTH_REQUIRED", 110]);
  await pool.query("UPDATE scope_accounts SET connection_status = 'ACTIVE' WHERE id = $1", [accountId]);

  // Payment asked for: every X allowance stops at once, also for the login check of another account.
  await pool.query(step("x-allowance", { units: 70, expires_at: "2999-01-01T00:00:00Z" }));
  assert.equal(await calls(() => ({ status: 402, body: { type: "https://api.x.com/2/problems/credits-depleted", billing_url: "https://example.com" } })), 1);
  assert.deepEqual([await used(), await lastFailure(accountId), await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: true })], [110, "PAYMENT_REQUIRED", "STOPPED"]);
  assert.equal(await calls(normal), 0);
  await assert.rejects(verify(other), code("BUDGET_EXHAUSTED"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM provider_allowances WHERE disabled_at IS NULL"), 0);
});

test("renewing a login: single use, never repeated, and only after the read was admitted", async () => {
  await allow();
  const accountId = await stub("42");
  await verify(accountId);
  const attempt = async (answer: typeof refreshAnswer) => { offset += 3 * HOUR; refreshAnswer = answer; await pool.query("UPDATE scope_accounts SET discovery_checkpoint = NULL"); const before = [sent.length, refreshes.length] as const; await collect(accountId, "DISCOVER_POSTS").catch(() => undefined); return [sent.length - before[0], refreshes.length - before[1]]; };
  const units = await used();
  // Not used: the same token stays valid, the account stays connected, and the reserved units come back.
  const offline = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  assert.deepEqual(await attempt(() => { throw offline; }), [0, 1]);
  assert.deepEqual(await attempt(() => new Response("{}", { status: 429 })), [0, 1]);
  assert.deepEqual([(await health(accountId)).connectionStatus, await used()], ["ACTIVE", units]);
  // No allowance: not even the token address is asked.
  await pool.query("UPDATE provider_allowances SET disabled_at = now()");
  assert.deepEqual(await attempt(() => tokens("42", 2)), [0, 0]);
  await pool.query("UPDATE provider_allowances SET disabled_at = NULL");
  assert.deepEqual(await attempt(() => tokens("42", 2)), [1, 1]);
  assert.deepEqual([sent.at(-1)!.token, refreshes.every((item) => item === "renew-1-profile-42")], ["access-2-profile-42", true]);
  // Lost answer: the token may be used up, so it is not sent again.
  assert.deepEqual(await attempt(() => { throw new Error("socket closed renew-2-profile-42"); }), [0, 1]);
  assert.equal((await health(accountId)).connectionStatus, "REAUTH_REQUIRED");
  assert.deepEqual(await attempt(() => tokens("42", 3)), [0, 0]);
  // A worker killed while renewing leaves its lease behind: the account asks for a new login instead of failing for ever.
  await pool.query("UPDATE scope_accounts SET connection_status = 'ACTIVE' WHERE id = $1", [accountId]);
  await pool.query("UPDATE credentials SET refresh_lease_owner = 'gone', refresh_lease_until = now() WHERE account_id = $1", [accountId]);
  assert.deepEqual(await attempt(() => tokens("42", 3)), [0, 0]);
  assert.equal((await health(accountId)).connectionStatus, "REAUTH_REQUIRED");
  // Refused by X ends the same way, after a new login.
  await connect(accountId, "42");
  assert.deepEqual([(await health(accountId)).loginPending, (await health(accountId)).credentialHealth, (await health(accountId)).connectionStatus], [true, "USABLE", "REAUTH_REQUIRED"]);
  await pool.query("UPDATE budget_reservations SET created_at = now() - interval '1 day' WHERE purpose = 'IDENTITY'");
  assert.equal((await verify(accountId)).outcome, "reconnected");
  assert.deepEqual(await attempt(() => new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 })), [0, 1]);
  assert.equal((await health(accountId)).connectionStatus, "REAUTH_REQUIRED");
});

test("reconnecting accepts only the same profile, and a second row for one profile waits for a person", async () => {
  await allow();
  const waited = () => pool.query("UPDATE budget_reservations SET created_at = now() - interval '1 day'");
  const accountId = await stub("42");
  const draft = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "by-hand" })).postId;
  // A post X did not list for this login is not matched, and nothing changes.
  await assert.rejects(verify(accountId, [{ postId: draft, externalPostId: "999" }]), code("VALIDATION_ERROR"));
  assert.equal((await health(accountId)).identityStatus, "UNVERIFIED");
  await waited();
  assert.equal((await verify(accountId, [{ postId: draft, externalPostId: "4201" }])).outcome, "upgraded");
  assert.equal(await used(), 70);
  await collect(accountId, "DISCOVER_POSTS");
  assert.deepEqual((await pool.query("SELECT external_post_id, manual_dedup_key FROM posts ORDER BY 1")).rows, [{ external_post_id: "4201", manual_dedup_key: "by-hand" }, { external_post_id: "4202", manual_dedup_key: null }]);
  await pool.query(step("x-limits", { units: 140 }));

  // A second row with a login for the same profile.
  const twin = await stub("42");
  const review = await verify(twin);
  assert.equal(review.outcome, "review_required");
  const calls = sent.length;
  assert.deepEqual(await verify(twin), review);
  assert.equal(sent.length, calls);
  const [open] = await listAccountReviews(pool, { actorUserId: member, scopeId });
  assert.deepEqual([open!.accountId, open!.targetAccountId, open!.matchedPosts], [twin, accountId, 0]);
  assert.equal((await decideAccountReview(pool, { actorUserId: owner, scopeId, reviewId: open!.reviewId, decision: "reject" })).status, "REJECTED");
  assert.deepEqual([(await listAccountReviews(pool, { actorUserId: owner, scopeId })).length, (await health(twin)).credentialHealth, (await health(accountId)).connectionStatus], [0, "NONE", "ACTIVE"]);

  // Disconnected, then a login for somebody else: refused, removed, and the account stays off.
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId });
  await waited();
  await connect(accountId, "55");
  await assert.rejects(verify(accountId), code("ACCOUNT_OWNERSHIP_CONFLICT"));
  assert.deepEqual([(await health(accountId)).connectionStatus, (await health(accountId)).credentialHealth], ["DISCONNECTED", "NONE"]);
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM social_profiles"), 1);
  await waited();
  await connect(accountId, "42");
  await assert.rejects(collect(accountId, "DISCOVER_POSTS"), code("CONFLICT"));
  assert.equal((await verify(accountId)).outcome, "reconnected");
  assert.deepEqual([(await health(accountId)).connectionStatus, (await health(accountId)).loginPending], ["ACTIVE", false]);
});

test("a member's refresh reads the list again and commits, and a member removed meanwhile stores nothing", async () => {
  await allow();
  const accountId = await stub("42");
  await verify(accountId);
  await collect(accountId, "DISCOVER_POSTS");
  await pool.query("UPDATE budget_reservations SET created_at = now() - interval '1 day'");
  await pool.query("UPDATE usage_policies SET refresh_request_limit = 5");
  const accepted = await requestAccountRefresh(pool, sender.boss, { actorUserId: member, scopeId, accountId, requestIdentity: "one", registry, paidCollectionEnabled: false });
  const { data } = (await pool.query<{ data: JobCommand }>("SELECT data FROM pgboss.job WHERE data ->> 'operationId' = $1", [accepted.operationId])).rows[0]!;
  assert.equal(data.kind, "DISCOVER_POSTS");
  offset = 60_000;
  await collectionHandlers(options()).DISCOVER_POSTS!(data, job());
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), 4);
  await pool.query("UPDATE budget_reservations SET created_at = now() - interval '1 day'");
  respond = async (path, token) => { await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE user_id = $1", [member]); return normal(path, token); };
  offset = 120_000;
  await assert.rejects(collect(accountId, "DISCOVER_POSTS", { actorUserId: member }), code("FORBIDDEN_SCOPE"));
  assert.equal(await countRows(pool, "SELECT count(*)::int AS count FROM post_snapshots"), 4);
});

test("the built worker reads nothing with an existing .env, one thing with the switch; preflight says why and sends nothing", async () => {
  await allow();
  const accountId = await stub("42");
  await verify(accountId);
  const log = join(directory, "network.log"), hook = join(directory, "hook.mjs");
  writeFileSync(hook, `import { appendFileSync } from "node:fs"; import net from "node:net"; const log = ${JSON.stringify(log)}; appendFileSync(log, "loaded\\n"); const connect = net.Socket.prototype.connect; net.Socket.prototype.connect = function (...args) { const to = args.flat().find((item) => item && typeof item === "object" && "port" in item); if (to && !["127.0.0.1", "localhost", undefined].includes(to.host)) { appendFileSync(log, "socket " + to.host + "\\n"); throw new Error("blocked"); } return connect.apply(this, args); }; globalThis.fetch = async (url) => { appendFileSync(log, String(url).split("?")[0] + "\\n"); throw new Error("blocked"); };`);
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? "", NODE_ENV: "production", DATABASE_URL: url, APP_BASE_URL: "https://irl.example", API_BASE_URL: "http://127.0.0.1:3001", INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z", SESSION_SECRET: "s".repeat(32),
    CREDENTIAL_ENCRYPTION_KEY: FIXTURE_KEY, CREDENTIAL_ENCRYPTION_KEY_ID: "fixture-key", GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "google-hidden", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com", X_CLIENT_ID: "client-hidden", X_CLIENT_SECRET: "secret-hidden", PAID_COLLECTION_ENABLED: "false",
  };
  const network = () => { try { return readFileSync(log, "utf8").split("\n").filter((line) => line && line !== "loaded"); } catch { return []; } };
  const worker = async (extra: Record<string, string>, done: () => Promise<boolean>) => {
    let output = "";
    const child = spawn(process.execPath, ["--import", hook, join(root, "apps/worker/dist/main.js")], { cwd: directory, env: { ...environment, ...extra } });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += String(chunk); });
    try { await waitFor(done).catch((error) => { throw new Error(`${error.message}\n${output}`); }); }
    finally { const ended = new Promise((resolve) => child.once("exit", resolve)); child.kill("SIGTERM"); await ended; }
    assert.doesNotMatch(output, /hidden|profile-42/);
  };
  const planned = (outcome: string) => async () => await countRows(pool, "SELECT count(*)::int AS count FROM collection_schedules WHERE purpose = 'DISCOVERY' AND last_outcome = $1", [outcome]) === 1;
  const preflight = (extra: Record<string, string> = {}, command = "preflight") => {
    const result = spawnSync(process.execPath, ["--import", hook, join(root, "apps/worker/dist/x-live.js"), command], { cwd: directory, env: { ...environment, ...extra }, encoding: "utf8" });
    assert.doesNotMatch(result.stdout + result.stderr, /hidden|profile-42|u42/);
    return { status: result.status, no: result.stdout.split("\n").filter((line) => line.startsWith("no ")), output: result.stdout };
  };

  // Everything is recorded and the login works; only the switch is missing, as in every .env from before.
  const off = preflight();
  assert.deepEqual([off.status, off.no], [2, ["no   reading X is switched on (X_LIVE_READS=true, the last step)"]]);
  await worker({}, planned("CAPABILITY_UNAVAILABLE"));
  await worker({ X_LIVE_READS: "false" }, async () => true);
  assert.deepEqual(network(), []);
  const on = preflight({ X_LIVE_READS: "true" });
  assert.deepEqual([on.status, on.no, /READY\. Used 10 of 140 units/.test(on.output)], [0, [], true]);
  await pool.query("INSERT INTO usage_policies (id, scope_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version) VALUES (gen_random_uuid(), $1, '[]', '15 minutes', 1, 0, 0, 0, 1)", [scopeId]);
  assert.match(preflight({ X_LIVE_READS: "true" }).no.join(), /^no {3}no scope or person limit/);
  await pool.query("DELETE FROM usage_policies WHERE scope_id = $1", [scopeId]);
  assert.match(on.output, /Posts published before 2026-01-01T00:00:00.000Z are not read/);
  // The switch next to paid collection is refused at the start.
  assert.match(preflight({ X_LIVE_READS: "true", PAID_COLLECTION_ENABLED: "true" }).output, /^no {3}settings are complete \(check: X_LIVE_READS\)/);
  assert.deepEqual([network(), await used()], [[], 10]);

  await pool.query("UPDATE collection_schedules SET next_run_at = now()");
  await worker({ X_LIVE_READS: "true" }, async () => await lostProviderCalls(pool, { provider: "x" }) === 1);
  assert.deepEqual(network(), ["https://api.x.com/2/users/42/tweets"]);
  const lost = preflight({ X_LIVE_READS: "true" });
  assert.deepEqual([lost.status, lost.no.length, /lost call/.test(lost.no[0]!)], [2, 1, true]);
  assert.match(preflight({}, "count-lost-calls").output, /^1 lost calls are now counted as charged/);
  await pool.query(step("x-stop"));
  assert.match(preflight({ X_LIVE_READS: "true" }).no.join(), /free credits, their expiry and recharge off are recorded/);
  assert.equal(network().length, 1);
});
