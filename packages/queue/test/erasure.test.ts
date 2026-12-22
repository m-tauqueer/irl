import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { FIXTURE_COLLECTORS, createCollectorRegistry, fixtureCollectorRuntime } from "@ca/domain";
import { beginErasure, bootstrapPersonalScope, claimRefreshLease, commitRefresh, createWorkspace, eraseScope, exportScope, leaveWorkspace, listAccountHealth, listAuthorizedScopes, removeMember, reportCeilings, saveXLogin, beginOAuthAttempt, sweepExpired } from "@ca/identity";
import { collectionHandlers, enqueueWithin, reportHandlers, requestReport, startQueueSender, type JobCommand, type QueueSender } from "../src/index.js";
import { countRows, freshDatabase } from "./helpers.js";
import { FIXTURE_KEY, fillScope, fixtureKeyring, openLimits, reportRuntime, rowsOfScope, tablesHolding } from "./scope-fixture.js";

let pool: pg.Pool, sender: QueueSender, allowanceId = "";
before(async () => {
  let url: string;
  ({ pool, url } = await freshDatabase("irl_queue_erasure"));
  sender = await startQueueSender(url);
  ({ allowanceId } = await openLimits(pool));
});
after(async () => { await sender.stop(); await pool.end(); });
const code = (expected: string) => (error: unknown) => error instanceof ContractError && error.code === expected;
const session = randomUUID();
const count = (sql: string, values: unknown[] = []) => countRows(pool, `SELECT count(*)::int AS count FROM ${sql}`, values);

let people = 0;
async function person(name: string): Promise<{ userId: string; personalScopeId: string; email: string; subject: string }> {
  people += 1;
  const subject = `${name}-${people}-subject`, email = `${name}-${people}@example.com`;
  return { ...await bootstrapPersonalScope(pool, { issuer: "https://accounts.google.com", subject, email, hostedDomain: "example.com" } as Parameters<typeof bootstrapPersonalScope>[1]), email, subject };
}
async function workspace(owner: string, name: string, members: Array<[string, "ADMIN" | "MEMBER"]> = []): Promise<string> {
  const { scopeId } = await createWorkspace(pool, { ownerUserId: owner, name });
  for (const [userId, role] of members) await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [scopeId, userId, role]);
  return scopeId;
}
async function erase(actorUserId: string, scopeId: string) {
  const { confirmation, phrase } = await beginErasure(pool, { actorUserId, sessionId: session, scopeId });
  return eraseScope(pool, { actorUserId, sessionId: session, scopeId, confirmation, phrase });
}
/** A fingerprint of everything another scope holds. */
async function contents(scopeId: string): Promise<string> {
  const result: string[] = [];
  for (const name of Object.keys(await rowsOfScope(pool, scopeId))) result.push(name, (await pool.query(`SELECT md5(COALESCE(string_agg(item::text, '|' ORDER BY item::text), '')) AS hash FROM "${name}" AS item WHERE scope_id = $1`, [scopeId])).rows[0].hash);
  return result.join(" ");
}
/** What counts against the limits, whoever used it. */
const used = async () => (await pool.query("SELECT allowance_type, sum(reserved_quantity)::int AS quantity, sum(reserved_tokens)::int AS tokens, sum(reserved_cost_micros)::int AS cost FROM budget_reservations WHERE state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN') GROUP BY 1 ORDER BY 1")).rows;

test("an erased workspace leaves an id, a kind, a time and usage totals, and nothing else anywhere", async () => {
  const owner = await person("owner"), admin = await person("admin"), member = await person("member");
  const scopeId = await workspace(owner.userId, "zq-gone-workspace", [[admin.userId, "ADMIN"], [member.userId, "MEMBER"]]);
  const otherId = await workspace(owner.userId, "zq-other-workspace");
  const gone = await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: admin.userId, mark: "zqgone", allowanceId });
  await fillScope(pool, sender, { scopeId: otherId, owner: owner.userId, connector: owner.userId, mark: "zqother", allowanceId });
  const preview = await beginErasure(pool, { actorUserId: owner.userId, sessionId: session, scopeId });
  assert.deepEqual([preview.kind, preview.phrase, preview.signIn, preview.removes], ["WORKSPACE", "zq-gone-workspace", null, { accounts: 2, posts: 2, readings: 4, reports: 1, members: 3 }]);
  // A table without a row here would prove nothing, and a new table must be added to the fixture and to erase_scope.
  const filled = await rowsOfScope(pool, scopeId);
  assert.deepEqual(Object.entries(filled).filter(([, rows]) => rows === 0), []);
  assert.ok(Object.keys(filled).length >= 23, String(Object.keys(filled).length));
  const marks = ["zqgone", "zq-gone", scopeId, gone.connected, gone.connectedPost, gone.manual, gone.manualPost, gone.reportRequestId, gone.credentialId, gone.binding];
  assert.ok((await tablesHolding(pool, marks)).includes("pgboss.job"));
  const usage = await used(), other = await contents(otherId);

  // Wrong role, wrong session, someone else's, expired, mistyped and invented confirmations change nothing.
  const input = { actorUserId: owner.userId, sessionId: session, scopeId, confirmation: preview.confirmation, phrase: preview.phrase };
  for (const [actor, expected] of [[admin.userId, "INSUFFICIENT_ROLE"], [member.userId, "INSUFFICIENT_ROLE"], [(await person("stranger")).userId, "FORBIDDEN_SCOPE"]] as const) {
    await assert.rejects(beginErasure(pool, { actorUserId: actor, sessionId: session, scopeId }), code(expected));
    await assert.rejects(eraseScope(pool, { ...input, actorUserId: actor }), code(expected));
  }
  await assert.rejects(eraseScope(pool, { ...input, sessionId: randomUUID() }), code("CONFLICT"));
  await assert.rejects(eraseScope(pool, { ...input, confirmation: randomUUID() }), code("CONFLICT"));
  await assert.rejects(eraseScope(pool, { ...input, now: new Date(Date.now() + 11 * 60_000) }), code("CONFLICT"));
  await assert.rejects(eraseScope(pool, { ...input, phrase: "zq-other-workspace" }), code("VALIDATION_ERROR"));
  assert.deepEqual(await rowsOfScope(pool, scopeId), filled);

  assert.deepEqual(await eraseScope(pool, input), { kind: "WORKSPACE", signIn: null, tombstones: [{ kind: "WORKSPACE", id: scopeId }] });
  const left = await rowsOfScope(pool, scopeId);
  assert.deepEqual(Object.entries(left).filter(([, rows]) => rows > 0).map(([name]) => name), ["budget_reservations"]);
  // The scope's own id is the only trace: the tombstone, the audit record and the usage totals.
  assert.deepEqual(await tablesHolding(pool, marks), ["public.audit_events", "public.budget_reservations", "public.erasure_tombstones"]);
  assert.deepEqual(await tablesHolding(pool, marks.filter((mark) => mark !== scopeId)), []);
  assert.deepEqual((await pool.query("SELECT subject_kind FROM erasure_tombstones WHERE subject_id = $1", [scopeId])).rows, [{ subject_kind: "WORKSPACE" }]);
  const audited = (await pool.query("SELECT actor_user_id, scope_id, target_ids, metadata FROM audit_events WHERE action = 'scope.erased'")).rows;
  assert.deepEqual([audited.length, audited[0].actor_user_id, audited[0].scope_id, audited[0].target_ids, Object.keys(audited[0].metadata)], [1, owner.userId, null, [scopeId], ["operationId"]]);
  // Erasing gives no allowance back, and other scopes are as they were.
  assert.deepEqual(await used(), usage);
  assert.equal(await contents(otherId), other);
  assert.deepEqual((await pool.query("SELECT DISTINCT account_id, operation_id, purpose, report_request_id FROM budget_reservations WHERE scope_id = $1", [scopeId])).rows, [{ account_id: null, operation_id: null, purpose: null, report_request_id: null }]);
  await assert.rejects(eraseScope(pool, input), code("FORBIDDEN_SCOPE"));
  await assert.rejects(withTransaction(pool, (client) => enqueueWithin(sender.boss, client, { operationId: randomUUID(), scopeId, kind: "DISCOVER_POSTS" })), { code: "23503" });
  // The profile is free again: the erasure is the one explicit way to release it (decision 0020).
  assert.equal(await count("social_profiles WHERE external_account_id = 'zqgone-profile'"), 0);
});

test("a Personal erasure removes the sign-in when nothing needs it, and keeps workspaces and departed admins' connections working", async () => {
  const owner = await person("team-owner"), admin = await person("zqdeparted"), solo = await person("zqsolo");
  const scopeId = await workspace(owner.userId, "Team", [[admin.userId, "ADMIN"]]);
  const team = await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: admin.userId, mark: "zqteam", allowanceId });
  await fillScope(pool, sender, { scopeId: admin.personalScopeId, owner: admin.userId, connector: admin.userId, mark: "zqprivate", allowanceId, workspace: false });
  await assert.rejects(beginErasure(pool, { actorUserId: owner.userId, sessionId: session, scopeId: admin.personalScopeId }), code("FORBIDDEN_SCOPE"));

  // Still an admin: Personal data goes, the sign-in stays, and there is a new empty Personal scope.
  assert.equal((await beginErasure(pool, { actorUserId: admin.userId, sessionId: session, scopeId: admin.personalScopeId })).signIn, "KEPT");
  assert.equal((await erase(admin.userId, admin.personalScopeId)).signIn, "KEPT");
  assert.deepEqual(await tablesHolding(pool, ["zqprivate"]), []);
  const scopes = await withTransaction(pool, (client) => listAuthorizedScopes(client, admin.userId));
  const fresh = scopes.find((scope) => scope.kind === "PERSONAL")!;
  assert.notEqual(fresh.scopeId, admin.personalScopeId);
  assert.deepEqual(scopes.map((scope) => scope.name).sort(), ["Personal", "Team"]);

  // Removed from the workspace, then erased: the person is gone, the team's data and connection are not.
  await removeMember(pool, { actorUserId: owner.userId, scopeId, memberUserId: admin.userId });
  assert.equal((await beginErasure(pool, { actorUserId: admin.userId, sessionId: session, scopeId: fresh.scopeId })).signIn, "REMOVED");
  assert.deepEqual((await erase(admin.userId, fresh.scopeId)).tombstones.map((item) => item.kind), ["PERSONAL", "SIGN_IN"]);
  assert.deepEqual(await tablesHolding(pool, [admin.email, admin.subject]), []);
  const health = (await listAccountHealth(pool, { actorUserId: owner.userId, scopeId })).find((account) => account.accountId === team.connected)!;
  assert.deepEqual([health.connectionStatus, health.credentialHealth], ["ACTIVE", "USABLE"]);
  assert.equal(await count("post_snapshots WHERE scope_id = $1", [scopeId]), 3);
  const lease = await claimRefreshLease(pool, { credentialId: team.credentialId, scopeId, workerId: "worker", keyring: fixtureKeyring() });
  assert.equal(lease.refreshToken, "zqteam-refresh");
  // The audit record of a person who is gone does not name them.
  assert.equal(await count("audit_events WHERE action = 'scope.erased' AND target_ids ? $1 AND actor_user_id IS NULL", [fresh.scopeId]), 1);
  // The same Google person starts as somebody new.
  const again = await bootstrapPersonalScope(pool, { issuer: "https://accounts.google.com", subject: admin.subject, email: admin.email, hostedDomain: "example.com" } as Parameters<typeof bootstrapPersonalScope>[1]);
  assert.notEqual(again.userId, admin.userId);
  assert.equal((await withTransaction(pool, (client) => listAuthorizedScopes(client, again.userId))).length, 1);

  // A personal limit is not escaped by erasing and signing in again.
  await fillScope(pool, sender, { scopeId: solo.personalScopeId, owner: solo.userId, connector: solo.userId, mark: "zqlimited", allowanceId, workspace: false, limit: true });
  // fillScope sets a limit for the scope itself: the limit and what was used under it move to the new scope.
  const under = "SELECT allowance_type, sum(reserved_quantity)::int AS used FROM budget_reservations WHERE scope_id = $1 AND state <> 'RELEASED' GROUP BY 1 ORDER BY 1";
  const policy = "SELECT refresh_request_limit, provider_unit_limit::text, ai_request_limit, ai_token_limit, manual_cooldown FROM usage_policies WHERE scope_id = $1";
  const [usedBefore, limitsBefore] = [(await pool.query(under, [solo.personalScopeId])).rows, (await pool.query(policy, [solo.personalScopeId])).rows];
  assert.equal(limitsBefore.length, 1);
  assert.equal((await erase(solo.userId, solo.personalScopeId)).signIn, "KEPT");
  const next = (await pool.query<{ id: string }>("SELECT id FROM scopes WHERE personal_owner_user_id = $1", [solo.userId])).rows[0]!.id;
  assert.notEqual(next, solo.personalScopeId);
  assert.deepEqual([(await pool.query(under, [next])).rows, (await pool.query(policy, [next])).rows], [usedBefore, limitsBefore]);
  assert.deepEqual(await tablesHolding(pool, ["zqlimited"]), []);
  await pool.query("INSERT INTO usage_policies (id, user_id, enabled_collectors, manual_cooldown, ai_request_limit, ai_token_limit, effective_version) VALUES ($1, $2, '[]', '1 minutes', 0, 0, 1)", [randomUUID(), solo.userId]);
  assert.equal((await erase(solo.userId, next)).signIn, "KEPT");
  // The workspace whose connector is gone can still be erased completely.
  await erase(owner.userId, scopeId);
  assert.deepEqual(await tablesHolding(pool, ["zqteam"]), []);
});

test("work in flight when a scope is erased stores nothing, brings nothing back, and stays charged", async () => {
  const owner = await person("flight");
  const setup = async (mark: string) => {
    const scopeId = await workspace(owner.userId, mark);
    return { ...await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: owner.userId, mark, allowanceId }) };
  };
  const gone = async (scopeId: string, mark: string) => {
    assert.deepEqual(Object.entries(await rowsOfScope(pool, scopeId)).filter(([, rows]) => rows > 0).map(([name]) => name), ["budget_reservations"]);
    assert.deepEqual(await tablesHolding(pool, [mark]), []);
  };

  // Collection: erased while the provider answers.
  const collecting = await setup("zqcollect");
  const definition = FIXTURE_COLLECTORS.find((item) => item.capabilityVersion === "fixture-read-complete")!;
  let calls = 0;
  const runtime = fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition, fetchPostMetrics: async (_context, request) => {
    calls += 1;
    await erase(owner.userId, collecting.scopeId);
    const observedAt = new Date();
    return { observedAt, reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}-late`, metrics: request.fields.map((name) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value: "9" })) })) };
  } });
  const collect = collectionHandlers({ pool, registry: createCollectorRegistry([runtime], { allowFixtures: true, nodeEnv: "test" }), paidCollectionEnabled: false, workerId: "worker:test" });
  await pool.query("UPDATE post_snapshots SET observed_at = now() - interval '2 days', collected_at = now() - interval '2 days' WHERE account_id = $1", [collecting.connected]);
  await pool.query("UPDATE posts SET published_at = now() - interval '3 days' WHERE id = $1", [collecting.connectedPost]);
  const command: JobCommand = { operationId: randomUUID(), scopeId: collecting.scopeId, kind: "COLLECT_POST_METRICS", accountId: collecting.connected, generation: 1 };
  const job = { retryCount: 0, retryLimit: 3, signal: new AbortController().signal };
  await assert.rejects(collect.COLLECT_POST_METRICS!(command, job));
  assert.equal(calls, 1);
  // Delivered again, it does not call.
  await assert.rejects(collect.COLLECT_POST_METRICS!(command, job), code("FORBIDDEN_SCOPE"));
  assert.equal(calls, 1);
  await gone(collecting.scopeId, "zqcollect");
  assert.deepEqual((await pool.query("SELECT state, sum(reserved_quantity)::int AS units FROM budget_reservations WHERE scope_id = $1 AND allowance_type = 'provider' GROUP BY 1 ORDER BY 1", [collecting.scopeId])).rows, [{ state: "CONFIRMED", units: 7 }, { state: "UNCERTAIN", units: 1 }]);

  // A report: erased while the model answers.
  const reporting = await setup("zqreport");
  let asked = 0;
  const model = reportRuntime(async () => { asked += 1; await erase(owner.userId, reporting.scopeId); });
  await pool.query("INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes) SELECT gen_random_uuid(), scope_id, account_id, post_id, binding_id, collection_run_id, 'zqreport-more', observed_at + interval '9 hours', collected_at + interval '9 hours', measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes FROM post_snapshots WHERE post_id = $1 LIMIT 1", [reporting.manualPost]);
  const { requestId } = await requestReport(pool, sender.boss, { actorUserId: owner.userId, scopeId: reporting.scopeId, subject: { type: "post", postId: reporting.manualPost }, requestIdentity: "again", runtime: model });
  const row = (await pool.query("SELECT * FROM report_requests WHERE id = $1", [requestId])).rows[0];
  const reportCommand: JobCommand = { operationId: row.operation_id, scopeId: reporting.scopeId, kind: "GENERATE_ANALYSIS", accountId: row.account_id, runId: row.id, generation: row.account_generation, actorUserId: owner.userId };
  const write = reportHandlers({ pool, runtime: model }).GENERATE_ANALYSIS!;
  await write(reportCommand, job);
  await write(reportCommand, job);
  assert.equal(asked, 1);
  await gone(reporting.scopeId, "zqreport");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM budget_reservations WHERE scope_id = $1 AND allowance_type = 'ai_attempt' AND state = 'UNCERTAIN' AND reserved_cost_micros > 0", [reporting.scopeId])).rows[0].count, 1);
  const ceilings = await withTransaction(pool, (client) => reportCeilings(client, { scopeId: reporting.scopeId, userId: owner.userId, runtime: model as Parameters<typeof reportCeilings>[1]["runtime"], now: new Date(), newRequest: true }));
  assert.equal(ceilings.state, "OPEN");

  // A login: erased between the platform's answer and saving it. And a token refresh the same way.
  const connecting = await setup("zqlogin");
  const started = await beginOAuthAttempt(pool, { actorUserId: owner.userId, sessionId: session, scopeId: connecting.scopeId, provider: "x", intendedAccountId: connecting.manual, returnPath: `/scopes/${connecting.scopeId}/accounts`, encryptionKey: FIXTURE_KEY });
  const lease = await claimRefreshLease(pool, { credentialId: connecting.credentialId, scopeId: connecting.scopeId, workerId: "worker", keyring: fixtureKeyring() });
  await assert.rejects(saveXLogin(pool, { state: started.state, code: "code", actorUserId: owner.userId, sessionId: session, clientId: "a", clientSecret: "b", redirectUri: "https://irl.example/callback", keyring: fixtureKeyring(),
    fetchImpl: async () => { await erase(owner.userId, connecting.scopeId); return Response.json({ access_token: "zqlogin-new", refresh_token: "zqlogin-new" }); } }), code("FORBIDDEN_SCOPE"));
  await assert.rejects(commitRefresh(pool, { credentialId: connecting.credentialId, scopeId: connecting.scopeId, workerId: "worker", leaseEpoch: lease.leaseEpoch, credentialVersion: lease.credentialVersion, accountGeneration: lease.accountGeneration, outcome: "SUCCEEDED", accessToken: "zqlogin-new", refreshToken: "zqlogin-new", keyring: fixtureKeyring() }), code("NOT_FOUND"));
  await gone(connecting.scopeId, "zqlogin");
});

test("an erasure racing with writers ends complete, and a second one at the same time finds nothing", async () => {
  const owner = await person("race");
  const scopeId = await workspace(owner.userId, "zqrace");
  const filled = await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: owner.userId, mark: "zqrace", allowanceId });
  const { confirmation, phrase } = await beginErasure(pool, { actorUserId: owner.userId, sessionId: session, scopeId });
  let writing = true;
  const { addManualObservation, createManualPost } = await import("@ca/identity");
  const writers = Array.from({ length: 6 }, async (_, writer) => {
    for (let index = 0; writing; index += 1) {
      const observedAt = new Date(Date.UTC(2026, 11, 1, 12, 0, index)).toISOString();
      await (writer % 2 === 0
        ? createManualPost(pool, { actorUserId: owner.userId, scopeId, accountId: filled.manual, dedupKey: `zqrace-${writer}-${index}`, publishedAt: null })
        : addManualObservation(pool, { actorUserId: owner.userId, scopeId, accountId: filled.manual, postId: filled.manualPost, observedAt, collectedAt: observedAt, observationKey: `zqrace-${writer}-${index}`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1" }] })
      ).catch((error: unknown) => { if (!(error instanceof ContractError)) throw error; });
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const input = { actorUserId: owner.userId, sessionId: session, scopeId, confirmation, phrase };
  const results = await Promise.allSettled([eraseScope(pool, input), eraseScope(pool, input)]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  writing = false;
  await Promise.all(writers);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(Object.entries(await rowsOfScope(pool, scopeId)).filter(([, rows]) => rows > 0).map(([name]) => name), ["budget_reservations"]);
  assert.deepEqual(await tablesHolding(pool, ["zqrace"]), []);
});

test("a running erasure refuses new requests; one that cannot get the scope in time erases nothing and opens it again", async () => {
  const owner = await person("busy"), member = await person("busy-member");
  const scopeId = await workspace(owner.userId, "Busy", [[member.userId, "MEMBER"]]);
  const { confirmation, phrase } = await beginErasure(pool, { actorUserId: owner.userId, sessionId: session, scopeId });
  const reading = await pool.connect();
  try {
    await reading.query("BEGIN");
    await reading.query("SELECT 1 FROM scopes WHERE id = $1 FOR SHARE", [scopeId]);
    const erasing = assert.rejects(eraseScope(pool, { actorUserId: owner.userId, sessionId: session, scopeId, confirmation, phrase, waitMs: 700 }), code("SERVICE_UNAVAILABLE"));
    for (let wait = 0; (await count("erasure_confirmations WHERE id = $1 AND started_at IS NOT NULL", [confirmation])) === 0; wait += 1) { assert.ok(wait < 60); await new Promise((resolve) => setTimeout(resolve, 5)); }
    await assert.rejects(listAccountHealth(pool, { actorUserId: member.userId, scopeId }), code("FORBIDDEN_SCOPE"));
    await erasing;
  } finally { await reading.query("ROLLBACK"); reading.release(); }
  assert.deepEqual(await listAccountHealth(pool, { actorUserId: member.userId, scopeId }), []);
  assert.equal(await count("scopes WHERE id = $1 AND lifecycle = 'ACTIVE'", [scopeId]), 1);
  // The same confirmation still works once the reader is gone.
  await eraseScope(pool, { actorUserId: owner.userId, sessionId: session, scopeId, confirmation, phrase });
  assert.equal(await count("scopes WHERE id = $1", [scopeId]), 0);
});

test("an export holds every stored record once, no secret, and only what the reader's role may see", async () => {
  const owner = await person("export"), member = await person("export-member");
  const scopeId = await workspace(owner.userId, "zq export", [[member.userId, "MEMBER"]]);
  const filled = await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: owner.userId, mark: "zqexport", allowanceId });
  await fillScope(pool, sender, { scopeId: member.personalScopeId, owner: member.userId, connector: member.userId, mark: "zqhidden", allowanceId, workspace: false });
  // More than one page of readings.
  await pool.query("INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes) SELECT gen_random_uuid(), scope_id, account_id, post_id, binding_id, collection_run_id, 'zqexport-' || n, observed_at + n * interval '1 minute', collected_at + n * interval '1 minute', measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes FROM (SELECT * FROM post_snapshots WHERE post_id = $1 LIMIT 1) one, generate_series(1, 2100) n", [filled.manualPost]);
  const read = async (actorUserId: string) => { let text = ""; for await (const part of exportScope(pool, { actorUserId, scopeId })) text += part; return { text, body: JSON.parse(text) as Record<string, Array<Record<string, unknown>>> & { counts: Record<string, number>; complete: boolean; leftOut: string[] } }; };
  const { text, body } = await read(owner.userId);
  assert.equal(body.complete, true);
  const stored = await rowsOfScope(pool, scopeId);
  const tables: Record<string, string> = { members: "memberships", invitations: "invites", accounts: "scope_accounts", sources: "collector_bindings", profileChecks: "account_identity_evidence", posts: "posts", postReadings: "post_snapshots", accountReadings: "account_snapshots", reports: "analysis_reports", reportRequests: "report_requests", imports: "import_batches", collectionRuns: "collection_runs", usage: "budget_reservations", activity: "audit_events" };
  for (const [section, table] of Object.entries(tables)) {
    assert.deepEqual([section, body[section]!.length, body.counts[section]], [section, stored[table], stored[table]]);
    assert.equal(new Set(body[section]!.map((item) => Object.values(item)[0])).size, stored[table]);
  }
  assert.ok(stored.post_snapshots! > 2100);
  // Every table is exported or left out on purpose.
  const leftOut = ["application_jobs", "collection_schedules", "credential_refresh_attempts", "credentials", "erasure_confirmations", "oauth_attempts", "request_attempts", "usage_ledger_entries", "usage_policies"];
  assert.deepEqual(Object.keys(stored).filter((table) => !Object.values(tables).includes(table)), leftOut);
  assert.deepEqual(body.postReadings!.find((item) => item.postId === filled.connectedPost)!.metrics, { likes: { availability: "PRESENT", quality: "EXACT", value: "7" } });
  for (const secret of ["zqexport-access", "zqexport-refresh", "ciphertext", "zqhidden", member.personalScopeId]) assert.equal(text.includes(secret), false, secret);
  // A member does not get invitations or activity, and the file says so.
  const former = await person("zqformer");
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'REMOVED')", [scopeId, former.userId]);
  assert.ok((await read(owner.userId)).text.includes(former.email));
  const limited = await read(member.userId);
  assert.equal(limited.text.includes(former.email), false);
  assert.deepEqual([limited.body.invitations, limited.body.activity, limited.text.includes("zqexport@example.com")], [undefined, undefined, false]);
  assert.ok(limited.body.leftOut.some((item) => item.startsWith("invitations")));
  // A report about a removed post keeps its place, not its text.
  await pool.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1", [filled.manualPost]);
  assert.deepEqual((await read(owner.userId)).body.reports!.map((item) => [item.withheld, item.text, item.evidence]), [[true, null, null]]);
  // Access that ends halfway ends the export.
  const parts = exportScope(pool, { actorUserId: member.userId, scopeId });
  await parts.next();
  await leaveWorkspace(pool, { userId: member.userId, scopeId });
  await assert.rejects(async () => { for await (const part of parts) void part; }, code("FORBIDDEN_SCOPE"));
});

test("the sweep removes helper records past their time and nothing else", async () => {
  const owner = await person("sweep");
  const scopeId = await workspace(owner.userId, "Sweep");
  await fillScope(pool, sender, { scopeId, owner: owner.userId, connector: owner.userId, mark: "zqsweep", allowanceId });
  await pool.query("INSERT INTO sessions (id, token_hash, user_id, idle_expires_at, absolute_expires_at, authentication_domain) VALUES ($1, $1::uuid::text, $2, now() + interval '1 hour', now() + interval '7 days', 'example.com')", [randomUUID(), owner.userId]);
  await pool.query("INSERT INTO login_attempts (id, state_hash, nonce_hash, code_verifier_ciphertext, expires_at) VALUES ($1, $1::uuid::text, 'n', '\\x00', now() + interval '10 minutes')", [randomUUID()]);
  await beginErasure(pool, { actorUserId: owner.userId, sessionId: session, scopeId });
  const kept = await rowsOfScope(pool, scopeId);
  const early = await sweepExpired(pool);
  assert.equal(early.ran, true);
  assert.deepEqual(await rowsOfScope(pool, scopeId), kept);
  const { removed } = await sweepExpired(pool, new Date(Date.now() + 60 * 24 * 60 * 60 * 1000));
  for (const [name, rows] of Object.entries(removed)) if (name !== "importPreviews") assert.ok(rows > 0, name);
  const left = await rowsOfScope(pool, scopeId);
  assert.deepEqual(Object.keys(kept).filter((name) => kept[name] !== left[name]), ["erasure_confirmations", "invites", "oauth_attempts"]);
  assert.deepEqual((await pool.query("SELECT rows FROM import_batches WHERE scope_id = $1", [scopeId])).rows, [{ rows: [] }]);
  assert.equal(await count("collection_runs WHERE checkpoints ? 'captured'"), 0);
  assert.equal(await count("sessions") + await count("login_attempts"), 0);
});
