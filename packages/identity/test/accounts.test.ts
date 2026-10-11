import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  beginOAuthAttempt,
  completeOAuthAttempt,
  createManualStub,
  createSession,
  createWorkspace,
  decryptString,
  disconnectVerifiedAccount,
  sha256,
  renameAccountDisplay,
  upgradeManualAccount,
  type VerifiedSocialIdentity,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_accounts";
const installationId = "00000000-0000-4000-8000-000000000001";
const cutoff = "2026-10-07T00:00:00.000Z";
const encryptionKey = Buffer.alloc(32, 7).toString("base64");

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
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 6 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2)", [installationId, cutoff]);
  return pool;
}

async function user(pool: pg.Pool, subject: string, email: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')",
    [id, subject, email],
  );
  return id;
}

async function session(pool: pg.Pool, userId: string): Promise<string> {
  const client = await pool.connect();
  try {
    return (await createSession(client, { userId, authenticationDomain: "example.com" })).sessionId;
  } finally {
    client.release();
  }
}

async function personal(pool: pg.Pool, userId: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO scopes (id, kind, personal_owner_user_id) VALUES ($1, 'PERSONAL', $2)", [id, userId]);
  return id;
}

function identity(externalAccountId: string, entityType = "profile", identityNamespace = "global"): VerifiedSocialIdentity {
  return { platform: "x", identityNamespace, externalAccountId, entityType, displayHandle: `@${externalAccountId}`, displayName: externalAccountId };
}

test("verified profiles have one owner and manual stubs cannot reserve them", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner", "owner@example.com");
  const member = await user(pool, "member", "member@example.com");
  const admin = await user(pool, "admin", "admin@example.com");
  const outsider = await user(pool, "outsider", "outsider@example.com");
  const ownerSession = await session(pool, owner);
  const memberSession = await session(pool, member);
  const adminSession = await session(pool, admin);
  const outsiderSession = await session(pool, outsider);
  const personalScope = await personal(pool, owner);
  const workspace = (await createWorkspace(pool, { ownerUserId: owner, name: "Alpha" })).scopeId;
  const otherWorkspace = (await createWorkspace(pool, { ownerUserId: outsider, name: "Beta" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [workspace, member]);

  const first = await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x", displayHandle: "@popular", displayName: "Popular" });
  const second = await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x", displayHandle: "@popular", displayName: "Again" });
  assert.notEqual(first.accountId, second.accountId);
  const profiles = await pool.query("SELECT count(*)::int AS count FROM social_profiles");
  assert.equal(profiles.rows[0].count, 0);
  const stored = await pool.query("SELECT identity_status, connection_status, social_profile_id, eligible_posts_since FROM scope_accounts WHERE id = $1", [first.accountId]);
  assert.equal(stored.rows[0].identity_status, "UNVERIFIED");
  assert.equal(stored.rows[0].connection_status, "MANUAL_ONLY");
  assert.equal(stored.rows[0].social_profile_id, null);
  assert.equal(new Date(stored.rows[0].eligible_posts_since).toISOString(), cutoff);
  await assert.rejects(
    () => createManualStub(pool, { actorUserId: member, scopeId: workspace, platform: "x", displayHandle: "@nope" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );

  const claimed = await completeOAuthAttempt(pool, {
    ...(await started(pool, owner, ownerSession, personalScope)),
    actorUserId: owner,
    sessionId: ownerSession,
    identity: identity("person-1"),
  });
  const page = await completeOAuthAttempt(pool, {
    ...(await started(pool, owner, ownerSession, personalScope)),
    actorUserId: owner,
    sessionId: ownerSession,
    identity: identity("person-1", "page"),
  });
  const namespaced = await completeOAuthAttempt(pool, {
    ...(await started(pool, owner, ownerSession, personalScope)),
    actorUserId: owner,
    sessionId: ownerSession,
    identity: identity("person-1", "profile", "app"),
  });
  assert.equal(new Set([claimed.accountId, page.accountId, namespaced.accountId]).size, 3);
  await renameAccountDisplay(pool, { actorUserId: owner, scopeId: personalScope, accountId: claimed.accountId, displayHandle: "@renamed", displayName: "Renamed" });
  const renamed = await pool.query(
    `SELECT scope_accounts.display_handle, social_profiles.external_account_id
     FROM scope_accounts JOIN social_profiles ON social_profiles.id = scope_accounts.social_profile_id WHERE scope_accounts.id = $1`,
    [claimed.accountId],
  );
  assert.equal(renamed.rows[0].display_handle, "@renamed");
  assert.equal(renamed.rows[0].external_account_id, "person-1");

  const ownerShared = await started(pool, owner, ownerSession, workspace);
  const outsiderShared = await started(pool, outsider, outsiderSession, otherWorkspace);
  const raced = await Promise.allSettled([
    completeOAuthAttempt(pool, { ...ownerShared, actorUserId: owner, sessionId: ownerSession, identity: identity("shared") }),
    completeOAuthAttempt(pool, { ...outsiderShared, actorUserId: outsider, sessionId: outsiderSession, identity: identity("shared") }),
  ]);
  assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(raced.filter((result) => result.status === "rejected" && result.reason instanceof ContractError && result.reason.code === "ACCOUNT_OWNERSHIP_CONFLICT").length, 1);
  const sharedProfiles = await pool.query("SELECT count(*)::int AS count FROM social_profiles WHERE external_account_id = 'shared'");
  assert.equal(sharedProfiles.rows[0].count, 1);

  await assert.rejects(
    async () => completeOAuthAttempt(pool, { ...(await started(pool, outsider, outsiderSession, otherWorkspace)), actorUserId: outsider, sessionId: outsiderSession, identity: identity("person-1") }),
    (error: unknown) => error instanceof ContractError && error.code === "ACCOUNT_OWNERSHIP_CONFLICT",
  );
  await assert.rejects(
    async () => completeOAuthAttempt(pool, { ...(await started(pool, owner, ownerSession, personalScope)), actorUserId: owner, sessionId: ownerSession, identity: identity("person-1") }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );

  const owned = await pool.query("SELECT id, social_profile_id FROM scope_accounts WHERE id = $1", [claimed.accountId]);
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId: personalScope, accountId: claimed.accountId });
  const disconnected = await pool.query("SELECT connection_status, social_profile_id, generation FROM scope_accounts WHERE id = $1", [claimed.accountId]);
  assert.equal(disconnected.rows[0].connection_status, "DISCONNECTED");
  assert.equal(disconnected.rows[0].social_profile_id, owned.rows[0].social_profile_id);
  assert.equal(disconnected.rows[0].generation, 2);
  await assert.rejects(
    async () => completeOAuthAttempt(pool, { ...(await started(pool, outsider, outsiderSession, otherWorkspace)), actorUserId: outsider, sessionId: outsiderSession, identity: identity("person-1") }),
    (error: unknown) => error instanceof ContractError && error.code === "ACCOUNT_OWNERSHIP_CONFLICT",
  );

  const reconnect = await started(pool, owner, ownerSession, personalScope, claimed.accountId);
  const reconnected = await completeOAuthAttempt(pool, { ...reconnect, actorUserId: owner, sessionId: ownerSession, identity: identity("person-1", "profile", "global") });
  assert.equal(reconnected.outcome, "reconnected");
  assert.equal(reconnected.accountId, claimed.accountId);
  await assert.rejects(
    async () => completeOAuthAttempt(pool, { ...(await started(pool, owner, ownerSession, personalScope, claimed.accountId)), actorUserId: owner, sessionId: ownerSession, identity: identity("other-person") }),
    (error: unknown) => error instanceof ContractError && error.code === "ACCOUNT_OWNERSHIP_CONFLICT",
  );
  const still = await pool.query("SELECT count(*)::int AS count FROM scope_accounts WHERE scope_id = $1", [personalScope]);
  assert.equal(still.rows[0].count, 3);

  const attempt = await started(pool, owner, ownerSession, workspace);
  await assert.rejects(
    () => completeOAuthAttempt(pool, { ...attempt, actorUserId: member, sessionId: memberSession, identity: identity("fresh") }),
    (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE",
  );
  await assert.rejects(
    () => completeOAuthAttempt(pool, { ...attempt, actorUserId: owner, sessionId: randomUUID(), identity: identity("fresh") }),
    (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE",
  );
  await assert.rejects(
    () => beginOAuthAttempt(pool, { actorUserId: member, sessionId: memberSession, scopeId: workspace, provider: "x", returnPath: `/scopes/${workspace}`, encryptionKey }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  for (const returnPath of ["https://evil.example/scopes", "//evil.example", "/scopes/not-a-uuid", "/personal/../scopes"]) {
    await assert.rejects(
      () => beginOAuthAttempt(pool, { actorUserId: owner, sessionId: ownerSession, scopeId: workspace, provider: "x", returnPath, encryptionKey }),
      (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
    );
  }
  const expired = await started(pool, owner, ownerSession, workspace);
  await pool.query("UPDATE oauth_attempts SET expires_at = clock_timestamp() - interval '1 minute' WHERE state_hash = $1", [sha256(expired.state)]);
  await assert.rejects(
    () => completeOAuthAttempt(pool, { ...expired, actorUserId: owner, sessionId: ownerSession, identity: identity("expired") }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  const parallel = await started(pool, owner, ownerSession, workspace);
  const callbacks = await Promise.allSettled([
    completeOAuthAttempt(pool, { ...parallel, actorUserId: owner, sessionId: ownerSession, identity: identity("parallel") }),
    completeOAuthAttempt(pool, { ...parallel, actorUserId: owner, sessionId: ownerSession, identity: identity("parallel") }),
  ]);
  assert.equal(callbacks.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(callbacks.filter((result) => result.status === "rejected" && result.reason instanceof ContractError && result.reason.code === "CONFLICT").length, 1);
  const parallelAccounts = await pool.query("SELECT count(*)::int AS count FROM social_profiles WHERE external_account_id = 'parallel'");
  assert.equal(parallelAccounts.rows[0].count, 1);
  const once = await started(pool, owner, ownerSession, workspace);
  const completed = await completeOAuthAttempt(pool, { ...once, actorUserId: owner, sessionId: ownerSession, identity: identity("once") });
  await assert.rejects(
    () => completeOAuthAttempt(pool, { ...once, actorUserId: owner, sessionId: ownerSession, identity: identity("once") }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.equal(completed.returnPath, `/scopes/${workspace}`);
  const verifier = await pool.query("SELECT pkce_verifier_ciphertext FROM oauth_attempts WHERE state_hash = $1", [sha256(once.state)]);
  assert.equal(JSON.stringify(completed).includes(decryptString(encryptionKey, verifier.rows[0].pkce_verifier_ciphertext)), false);

  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')", [workspace, admin]);
  const removed = await started(pool, admin, adminSession, workspace);
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [workspace, admin]);
  await assert.rejects(
    () => completeOAuthAttempt(pool, { ...removed, actorUserId: admin, sessionId: adminSession, identity: identity("removed") }),
    (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE",
  );

  const stub = await createManualStub(pool, { actorUserId: outsider, scopeId: otherWorkspace, platform: "x", displayHandle: "@upgrade" });
  const postId = randomUUID();
  const foreignPost = randomUUID();
  await pool.query(
    "INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'own', clock_timestamp(), 'MANUAL'), ($4, $5, $6, 'other', clock_timestamp(), 'MANUAL')",
    [postId, otherWorkspace, stub.accountId, foreignPost, personalScope, claimed.accountId],
  );
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: outsider, scopeId: otherWorkspace, accountId: stub.accountId, identity: identity("person-1"), posts: [{ postId, externalPostId: "post-1" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "ACCOUNT_OWNERSHIP_CONFLICT",
  );
  const unchanged = await pool.query("SELECT identity_status, social_profile_id FROM scope_accounts WHERE id = $1", [stub.accountId]);
  assert.equal(unchanged.rows[0].identity_status, "UNVERIFIED");
  assert.equal(unchanged.rows[0].social_profile_id, null);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: outsider, scopeId: otherWorkspace, accountId: stub.accountId, identity: identity("new-official"), posts: [{ postId: foreignPost, externalPostId: "nope" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
  );
  const duplicate = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, discovered_at, metadata_source) VALUES ($1, $2, $3, 'dup', clock_timestamp(), 'MANUAL')", [duplicate, otherWorkspace, stub.accountId]);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: outsider, scopeId: otherWorkspace, accountId: stub.accountId, identity: identity("rolled-back"), posts: [{ postId, externalPostId: "same" }, { postId: duplicate, externalPostId: "same" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  const rolled = await pool.query("SELECT identity_status FROM scope_accounts WHERE id = $1", [stub.accountId]);
  assert.equal(rolled.rows[0].identity_status, "UNVERIFIED");
  const upgraded = await upgradeManualAccount(pool, { actorUserId: outsider, scopeId: otherWorkspace, accountId: stub.accountId, identity: identity("new-official"), posts: [{ postId, externalPostId: "post-1" }] });
  assert.equal(upgraded.accountId, stub.accountId);
  const official = await pool.query(
    `SELECT scope_accounts.identity_status, posts.external_post_id, posts.metadata_source, posts.manual_dedup_key
     FROM scope_accounts JOIN posts ON posts.account_id = scope_accounts.id WHERE scope_accounts.id = $1 AND posts.id = $2`,
    [stub.accountId, postId],
  );
  assert.equal(official.rows[0].identity_status, "VERIFIED");
  assert.equal(official.rows[0].external_post_id, "post-1");
  assert.equal(official.rows[0].metadata_source, "MANUAL");
  assert.equal(official.rows[0].manual_dedup_key, "own");
  const sameScopeStub = await createManualStub(pool, { actorUserId: outsider, scopeId: otherWorkspace, platform: "x", displayHandle: "@again" });
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: outsider, scopeId: otherWorkspace, accountId: sameScopeStub.accountId, identity: identity("new-official"), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  const secondStub = await pool.query("SELECT identity_status FROM scope_accounts WHERE id = $1", [sameScopeStub.accountId]);
  assert.equal(secondStub.rows[0].identity_status, "UNVERIFIED");
  await pool.end();
});

async function started(pool: pg.Pool, actorUserId: string, sessionId: string, scopeId: string, intendedAccountId?: string) {
  const start = await beginOAuthAttempt(pool, {
    actorUserId,
    sessionId,
    scopeId,
    provider: "x",
    ...(intendedAccountId ? { intendedAccountId } : {}),
    returnPath: scopeId ? `/scopes/${scopeId}` : "/personal",
    encryptionKey,
  });
  return { state: start.state, nonce: start.nonce };
}
