import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { acceptInvite, admitMeteredAction, authorize, bootstrapPersonalScope, createInvite, createSession, createWorkspace, leaveWorkspace, previewInvite, readSession, removeMember, revokeInvite, transferOwner } from "../src/index.js";
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const url = new URL(adminUrl); url.pathname = "/irl_phase2_regressions";
const pool = new pg.Pool({ connectionString: url.toString(), max: 8, connectionTimeoutMillis: 1000 });
before(async () => {
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 1000 });
  try {
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS "irl_phase2_regressions" WITH (FORCE)');
    await admin.query('CREATE DATABASE "irl_phase2_regressions"');
  } finally { await admin.end(); }
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
});
after(async () => { await pool.end(); });
async function user(subject: string = randomUUID()) {
  return bootstrapPersonalScope(pool, { issuer: "https://accounts.google.com", subject, email: `${subject}@example.com`, hostedDomain: "example.com", nonce: "nonce" });
}
async function joined(ownerId: string, scopeId: string, role: "MEMBER" | "ADMIN" = "MEMBER") {
  const actor = await user();
  const email = (await pool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [actor.userId])).rows[0]!.email;
  const invite = await createInvite(pool, { actorUserId: ownerId, scopeId, email, role });
  await acceptInvite(pool, { token: invite.token, userId: actor.userId });
  return actor;
}
async function withClient<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> { const client = await pool.connect(); try { return await fn(client); } finally { client.release(); } }
const code = (expected: string) => (error: unknown) => error instanceof ContractError && error.code === expected;

test("removed admins rejoin at the newly invited role without reviving stale authority", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Rejoin" });
  const member = await joined(owner.userId, scope.scopeId, "ADMIN");
  await removeMember(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, memberUserId: member.userId });
  const email = (await pool.query("SELECT email FROM users WHERE id = $1", [member.userId])).rows[0].email;
  const invite = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email, role: "MEMBER" });
  assert.equal((await acceptInvite(pool, { token: invite.token, userId: member.userId })).role, "MEMBER");
  assert.equal((await withClient((client) => authorize(client, member.userId, scope.scopeId, "read"))).role, "MEMBER");
  await assert.rejects(withClient((client) => authorize(client, member.userId, scope.scopeId, "manage_connector")), code("INSUFFICIENT_ROLE"));
});
test("invite acceptance uses the persisted identity rather than a caller-supplied email", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Identity" });
  const outsider = await user();
  const invite = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email: "someone@example.com", role: "MEMBER" });
  await assert.rejects(acceptInvite(pool, { token: invite.token, userId: outsider.userId, email: "someone@example.com" }), code("FORBIDDEN_SCOPE"));
  assert.equal((await pool.query("SELECT accepted_at FROM invites WHERE id = $1", [invite.inviteId])).rows[0].accepted_at, null);
});
test("removing an inviter invalidates their outstanding invites", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Stale invitation" });
  const admin = await joined(owner.userId, scope.scopeId, "ADMIN");
  const invite = await createInvite(pool, { actorUserId: admin.userId, scopeId: scope.scopeId, email: "next@example.com", role: "MEMBER" });
  await removeMember(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, memberUserId: admin.userId });
  await assert.rejects(withClient((client) => previewInvite(client, invite.token)), code("INVITE_INVALID"));
  const email = (await pool.query("SELECT email FROM users WHERE id = $1", [admin.userId])).rows[0].email;
  const fresh = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email, role: "ADMIN" });
  await acceptInvite(pool, { token: fresh.token, userId: admin.userId });
  await assert.rejects(withClient((client) => previewInvite(client, invite.token)), code("INVITE_INVALID"));
});
test("admins cannot revoke owner-issued admin invitations", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Hierarchy" });
  const admin = await joined(owner.userId, scope.scopeId, "ADMIN");
  const invite = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email: "next@example.com", role: "ADMIN" });
  await assert.rejects(revokeInvite(pool, { actorUserId: admin.userId, scopeId: scope.scopeId, inviteId: invite.inviteId }), code("INSUFFICIENT_ROLE"));
});
test("personal scopes reject workspace-only operations", async () => {
  const owner = await user();
  await assert.rejects(createInvite(pool, { actorUserId: owner.userId, scopeId: owner.personalScopeId, email: "next@example.com", role: "MEMBER" }), code("FORBIDDEN_SCOPE"));
  await assert.rejects(withClient((client) => authorize(client, owner.userId, owner.personalScopeId, "leave")), code("INSUFFICIENT_ROLE"));
});
test("concurrent transfers recheck owner authority under the workspace lock", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Transfer race" });
  const a = await joined(owner.userId, scope.scopeId), b = await joined(owner.userId, scope.scopeId);
  const result = await Promise.allSettled([a, b].map((next) => transferOwner(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, nextOwnerUserId: next.userId })));
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  const owners = await pool.query("SELECT user_id FROM memberships WHERE scope_id = $1 AND role = 'OWNER' AND status = 'ACTIVE'", [scope.scopeId]);
  assert.equal(owners.rowCount, 1);
  await assert.rejects(transferOwner(pool, { actorUserId: owners.rows[0].user_id, scopeId: scope.scopeId, nextOwnerUserId: owners.rows[0].user_id }), code("VALIDATION_ERROR"));
});
test("concurrent owner departures retain one active owner", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Leave race" });
  const other = await joined(owner.userId, scope.scopeId);
  await pool.query("UPDATE memberships SET role = 'OWNER' WHERE scope_id = $1 AND user_id = $2", [scope.scopeId, other.userId]);
  const result = await Promise.allSettled([owner, other].map((actor) => leaveWorkspace(pool, { scopeId: scope.scopeId, userId: actor.userId })));
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal((await pool.query("SELECT 1 FROM memberships WHERE scope_id = $1 AND role = 'OWNER' AND status = 'ACTIVE'", [scope.scopeId])).rowCount, 1);
});
test("deactivation and current allowed-domain policy revoke session authority", async () => {
  const actor = await user();
  const session = await withClient((client) => createSession(client, { userId: actor.userId, authenticationDomain: "example.com" }));
  assert.equal(await withClient((client) => readSession(client, session.token, new Date(), ["other.example"])), undefined);
  await pool.query("UPDATE users SET status = 'DEACTIVATED' WHERE id = $1", [actor.userId]);
  assert.equal(await withClient((client) => readSession(client, session.token)), undefined);
  await pool.query("UPDATE users SET status = 'ACTIVE' WHERE id = $1", [actor.userId]);
  assert.equal(await withClient((client) => readSession(client, session.token)), undefined);
  await pool.query("UPDATE users SET status = 'DEACTIVATED' WHERE id = $1", [actor.userId]);
  await assert.rejects(withClient((client) => authorize(client, actor.userId, actor.personalScopeId, "refresh")), code("UNAUTHENTICATED"));
  await assert.rejects(withClient((client) => createSession(client, { userId: actor.userId, authenticationDomain: "example.com" })));
});
test("Google issuer alias reconciliation retains the existing user and personal scope", async () => {
  const actor = await user("legacy-google-alias");
  await pool.query("UPDATE users SET google_issuer = 'accounts.google.com' WHERE id = $1", [actor.userId]);
  const repeat = await user("legacy-google-alias");
  assert.deepEqual(repeat, actor);
  await pool.query("UPDATE users SET status = 'DEACTIVATED' WHERE id = $1", [actor.userId]);
  await assert.rejects(user("legacy-google-alias"));
});
test("shared admission is atomic across requesters and scopes and retries cannot cross identities", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Caps" });
  const member = await joined(owner.userId, scope.scopeId);
  await pool.query("TRUNCATE usage_ledger_entries, budget_reservations, usage_policies");
  await pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, ai_request_limit, refresh_request_limit, ai_token_limit, effective_version) VALUES ($1, '[]', '15m', 1, 1, 0, 1)", [randomUUID()]);
  const a = { scopeId: scope.scopeId, userId: owner.userId, action: "refresh" as const, requestIdentity: "same-command" };
  await Promise.all([admitMeteredAction(pool, a), admitMeteredAction(pool, a)]);
  assert.equal((await pool.query("SELECT 1 FROM budget_reservations")).rowCount, 1);
  await assert.rejects(admitMeteredAction(pool, { ...a, userId: member.userId }), code("CONFLICT"));
  await assert.rejects(admitMeteredAction(pool, { ...a, action: "generate_ai" }), code("CONFLICT"));
  await assert.rejects(admitMeteredAction(pool, { ...a, userId: member.userId, requestIdentity: "second-member" }), code("BUDGET_EXHAUSTED"));
  await assert.rejects(admitMeteredAction(pool, { ...a, scopeId: owner.personalScopeId, requestIdentity: "second-scope" }), code("BUDGET_EXHAUSTED"));
  await admitMeteredAction(pool, { ...a, action: "generate_ai", requestIdentity: "ai-has-separate-limit" });
});
test("scope and requester caps tighten the installation allowance without impersonating a global policy", async () => {
  const actor = await user(), other = await user();
  await pool.query("TRUNCATE usage_ledger_entries, budget_reservations, usage_policies");
  async function policy(scopeId: string | null, userId: string | null, limit: number, version: number) {
    await pool.query("INSERT INTO usage_policies (id, scope_id, user_id, enabled_collectors, manual_cooldown, ai_request_limit, refresh_request_limit, ai_token_limit, effective_version) VALUES ($1, $2, $3, '[]', '15m', 0, $4, 0, $5)", [randomUUID(), scopeId, userId, limit, version]);
  }
  await policy(null, null, 10, 1);
  await policy(actor.personalScopeId, null, 1, 2);
  await policy(null, other.userId, 0, 99);
  const input = { scopeId: actor.personalScopeId, userId: actor.userId, action: "refresh" as const, requestIdentity: "first" };
  await admitMeteredAction(pool, input);
  await assert.rejects(admitMeteredAction(pool, { ...input, requestIdentity: "second" }), code("BUDGET_EXHAUSTED"));
  await assert.rejects(admitMeteredAction(pool, { ...input, userId: other.userId, scopeId: other.personalScopeId }), code("BUDGET_EXHAUSTED"));
  await pool.query("DELETE FROM usage_policies WHERE scope_id IS NULL AND user_id IS NULL");
  await assert.rejects(admitMeteredAction(pool, { ...input, requestIdentity: "no-global-policy" }), code("BUDGET_EXHAUSTED"));
});

test("an owner-approved admin invite can promote an existing member without demoting higher roles", async () => {
  const owner = await user(), scope = await createWorkspace(pool, { ownerUserId: owner.userId, name: "Promote" });
  const member = await joined(owner.userId, scope.scopeId);
  const email = (await pool.query("SELECT email FROM users WHERE id = $1", [member.userId])).rows[0].email;
  const invite = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email, role: "ADMIN" });
  assert.equal((await acceptInvite(pool, { token: invite.token, userId: member.userId })).role, "ADMIN");
  const lowerInvite = await createInvite(pool, { actorUserId: owner.userId, scopeId: scope.scopeId, email, role: "MEMBER" });
  assert.equal((await acceptInvite(pool, { token: lowerInvite.token, userId: member.userId })).role, "ADMIN");
});

test("session idle and absolute expiry cannot be bypassed or extended past the absolute lifetime", async () => {
  const actor = await user();
  const now = new Date();
  const session = await withClient((client) => createSession(client, { userId: actor.userId, authenticationDomain: "example.com", now }));
  assert.equal(await withClient((client) => readSession(client, session.token, new Date(now.getTime() + 12 * 60 * 60 * 1000))), undefined);
  // Force an overlong idle expiry to prove the independent absolute fence.
  const expiry = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await pool.query("UPDATE sessions SET idle_expires_at = $2 WHERE id = $1", [session.sessionId, new Date(expiry.getTime() + 24 * 60 * 60 * 1000)]);
  assert.equal(await withClient((client) => readSession(client, session.token, new Date(expiry.getTime() + 1))), undefined);
  await withClient((client) => readSession(client, session.token, new Date(expiry.getTime() - 1000)));
  const row = (await pool.query("SELECT idle_expires_at, absolute_expires_at FROM sessions WHERE id = $1", [session.sessionId])).rows[0];
  assert.equal(row.idle_expires_at.getTime(), row.absolute_expires_at.getTime());
});

test("reauthentication rotates the presented session without logging out other devices", async () => {
  const { rotateSession } = await import("../src/index.js");
  const actor = await user();
  const previous = await withClient((client) => createSession(client, { userId: actor.userId, authenticationDomain: "example.com" }));
  const otherDevice = await withClient((client) => createSession(client, { userId: actor.userId, authenticationDomain: "example.com" }));
  const next = await rotateSession(pool, { userId: actor.userId, authenticationDomain: "example.com", previousToken: previous.token });
  assert.notEqual(next.token, previous.token);
  assert.equal(await withClient((client) => readSession(client, previous.token)), undefined);
  assert.equal((await withClient((client) => readSession(client, next.token)))?.userId, actor.userId);
  assert.equal((await withClient((client) => readSession(client, otherDevice.token)))?.userId, actor.userId);
});
