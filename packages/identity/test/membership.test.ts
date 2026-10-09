import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  acceptInvite,
  admitMeteredAction,
  authorize,
  createInvite,
  createWorkspace,
  leaveWorkspace,
  previewInvite,
  removeMember,
  requireScopedPost,
  revokeInvite,
  transferOwner,
  NotFoundError,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_membership";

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
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    { env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) }, stdio: "pipe" },
  );
  return new pg.Pool({ connectionString: databaseUrl(databaseName), max: 6 });
}

async function user(pool: pg.Pool, subject: string, email: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')",
    [id, subject, email],
  );
  return id;
}

test("workspaces, invites, acceptance, and ownership stay isolated", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner", "owner@example.com");
  const admin = await user(pool, "admin", "admin@example.com");
  const member = await user(pool, "member", "member@example.com");
  const other = await user(pool, "other", "other@example.com");
  const created = await Promise.all([
    createWorkspace(pool, { ownerUserId: owner, name: "Alpha" }),
    createWorkspace(pool, { ownerUserId: owner, name: "Beta" }),
  ]);
  assert.notEqual(created[0]?.scopeId, created[1]?.scopeId);
  const alpha = created[0]!.scopeId;
  const beta = created[1]!.scopeId;

  const adminInvite = await createInvite(pool, { actorUserId: owner, scopeId: alpha, email: "admin@example.com", role: "ADMIN" });
  await acceptInvite(pool, { token: adminInvite.token, userId: admin, email: "admin@example.com" });
  const memberInvite = await createInvite(pool, { actorUserId: admin, scopeId: alpha, email: "member@example.com", role: "MEMBER" });
  await assert.rejects(
    () => createInvite(pool, { actorUserId: admin, scopeId: alpha, email: "other@example.com", role: "ADMIN" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await assert.rejects(
    () => createInvite(pool, { actorUserId: member, scopeId: alpha, email: "other@example.com", role: "MEMBER" }),
    (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE",
  );

  const client = await pool.connect();
  const preview = await previewInvite(client, memberInvite.token);
  assert.deepEqual(Object.keys(preview).sort(), ["expiresAt", "role", "workspaceName"]);
  assert.equal(preview.workspaceName, "Alpha");
  client.release();

  const revoked = await createInvite(pool, { actorUserId: owner, scopeId: alpha, email: "other@example.com", role: "MEMBER" });
  await revokeInvite(pool, { actorUserId: owner, scopeId: alpha, inviteId: revoked.inviteId });
  await assert.rejects(() => pool.connect().then(async (previewClient) => {
    try {
      await previewInvite(previewClient, revoked.token);
    } finally {
      previewClient.release();
    }
  }));

  await acceptInvite(pool, { token: memberInvite.token, userId: member, email: "member@example.com" });
  await assert.rejects(() => acceptInvite(pool, { token: memberInvite.token, userId: member, email: "member@example.com" }));
  await assert.rejects(async () => {
    const mismatched = await createInvite(pool, { actorUserId: owner, scopeId: beta, email: "member@example.com", role: "ADMIN" });
    await acceptInvite(pool, { token: mismatched.token, userId: other, email: "wrong@example.com" });
  });

  const betaMember = await createInvite(pool, { actorUserId: owner, scopeId: beta, email: "member@example.com", role: "ADMIN" });
  const accepted = await acceptInvite(pool, { token: betaMember.token, userId: member, email: "member@example.com" });
  assert.equal(accepted.role, "ADMIN");
  const alphaRole = await pool.query("SELECT role FROM memberships WHERE scope_id = $1 AND user_id = $2", [alpha, member]);
  assert.equal(alphaRole.rows[0].role, "MEMBER");

  const ownerInvite = await createInvite(pool, { actorUserId: owner, scopeId: alpha, email: "owner@example.com", role: "MEMBER" });
  const stayed = await acceptInvite(pool, { token: ownerInvite.token, userId: owner, email: "owner@example.com" });
  assert.equal(stayed.role, "OWNER");

  await removeMember(pool, { actorUserId: admin, scopeId: alpha, memberUserId: member });
  const access = await pool.connect();
  await assert.rejects(() => authorize(access, member, alpha, "read"), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  await assert.rejects(() => authorize(access, other, alpha, "read"), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  const personal = randomUUID();
  await pool.query("INSERT INTO scopes (id, kind, personal_owner_user_id) VALUES ($1, 'PERSONAL', $2)", [personal, member]);
  await assert.rejects(() => authorize(access, other, personal, "read"), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  const postId = randomUUID();
  const accountId = randomUUID();
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', clock_timestamp())",
    [accountId, alpha],
  );
  await pool.query(
    "INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'local', clock_timestamp(), 'manual')",
    [postId, alpha, accountId],
  );
  await requireScopedPost(access, alpha, postId);
  await assert.rejects(() => requireScopedPost(access, beta, postId), NotFoundError);
  access.release();

  await assert.rejects(() => leaveWorkspace(pool, { userId: owner, scopeId: alpha }));
  await transferOwner(pool, { actorUserId: owner, scopeId: alpha, nextOwnerUserId: admin });
  const roles = await pool.query("SELECT user_id, role FROM memberships WHERE scope_id = $1 AND status = 'ACTIVE' ORDER BY role", [alpha]);
  assert.equal(roles.rows.find((row) => row.user_id === admin)?.role, "OWNER");
  assert.equal(roles.rows.find((row) => row.user_id === owner)?.role, "ADMIN");
  const account = await pool.query("SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2", [accountId, alpha]);
  assert.equal(account.rowCount, 1);

  await pool.query(
    "INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, ai_request_limit, ai_token_limit, effective_version) VALUES ($1, '[]'::jsonb, '15m', 0, 0, 1)",
    [randomUUID()],
  );
  await assert.rejects(
    () => admitMeteredAction(pool, { userId: admin, scopeId: alpha, action: "refresh", requestIdentity: "owner-refresh" }),
    (error: unknown) => error instanceof ContractError && error.code === "BUDGET_EXHAUSTED",
  );
  await pool.query("UPDATE usage_policies SET refresh_request_limit = 1");
  await admitMeteredAction(pool, { userId: admin, scopeId: alpha, action: "refresh", requestIdentity: "owner-refresh" });
  const policyClient = await pool.connect();
  await assert.rejects(() => authorize(policyClient, other, beta, "import_metrics"), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  const betaMemberInvite = await createInvite(pool, { actorUserId: owner, scopeId: beta, email: "other@example.com", role: "MEMBER" });
  await acceptInvite(pool, { token: betaMemberInvite.token, userId: other, email: "other@example.com" });
  await assert.rejects(() => authorize(policyClient, other, beta, "import_metrics"), (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE");
  policyClient.release();
  const racer = await user(pool, "racer", "racer@example.com");
  const raceInvite = await createInvite(pool, { actorUserId: owner, scopeId: beta, email: "racer@example.com", role: "MEMBER" });
  const race = await Promise.allSettled([
    acceptInvite(pool, { token: raceInvite.token, userId: racer, email: "racer@example.com" }),
    acceptInvite(pool, { token: raceInvite.token, userId: racer, email: "racer@example.com" }),
  ]);
  assert.equal(race.filter((result) => result.status === "fulfilled").length, 1);
  await pool.end();
});
