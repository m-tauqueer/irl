import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  claimRefreshLease,
  commitDiscoveryPage,
  commitRefresh,
  createWorkspace,
  disconnectVerifiedAccount,
  listAccountHealth,
  recordCollectionFailure,
  rejectInvalidAttribution,
  storeOfficialCredential,
  appendSnapshotCorrection,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_collection";
const installationId = "00000000-0000-4000-8000-000000000001";
const encryptionKey = Buffer.alloc(32, 9).toString("base64");
const otherKey = Buffer.alloc(32, 4).toString("base64");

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
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2)", [installationId, "2026-10-07T00:00:00.000Z"]);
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

async function verifiedAccount(pool: pg.Pool, scopeId: string): Promise<string> {
  const profileId = randomUUID();
  const accountId = randomUUID();
  await pool.query(
    "INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'global', $2, 'profile', clock_timestamp())",
    [profileId, accountId],
  );
  await pool.query(
    `INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, identity_status, connection_status, eligible_posts_since)
     VALUES ($1, $2, $3, 'x', '@owned', 'VERIFIED', 'ACTIVE', $4)`,
    [accountId, scopeId, profileId, "2026-10-07T00:00:00.000Z"],
  );
  return accountId;
}

test("credentials stay encrypted, leased, and fenced", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner", "owner@example.com");
  const admin = await user(pool, "admin", "admin@example.com");
  const member = await user(pool, "member", "member@example.com");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Alpha" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE'), ($1, $3, 'MEMBER', 'ACTIVE')", [scopeId, admin, member]);
  const accountId = await verifiedAccount(pool, scopeId);
  const stored = await storeOfficialCredential(pool, {
    actorUserId: admin, scopeId, accountId, accessToken: "access-secret", refreshToken: "refresh-secret",
    encryptionKey, keyId: "local-1", capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  assert.equal(stored.credentialVersion, 1);
  const raw = await pool.query("SELECT access_ciphertext, granted_by_user_id, encryption_key_version FROM credentials WHERE id = $1", [stored.credentialId]);
  assert.equal(raw.rows[0].encryption_key_version, "local-1");
  assert.equal(raw.rows[0].granted_by_user_id, admin);
  assert.equal(Buffer.from(raw.rows[0].access_ciphertext).includes(Buffer.from("access-secret")), false);
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: stored.credentialId, scopeId, workerId: "worker-a", encryptionKey: otherKey }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED" && !error.message.includes("access-secret"),
  );
  await pool.query("UPDATE credentials SET refresh_ciphertext = set_byte(refresh_ciphertext, 20, get_byte(refresh_ciphertext, 20) # 1) WHERE id = $1", [stored.credentialId]);
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: stored.credentialId, scopeId, workerId: "worker-a", encryptionKey }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED",
  );
  const replaced = await storeOfficialCredential(pool, {
    actorUserId: admin, scopeId, accountId, accessToken: "access-secret", refreshToken: "refresh-secret",
    encryptionKey, keyId: "local-1", capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  const first = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-a", encryptionKey });
  assert.equal(first.refreshToken, "refresh-secret");
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-b", encryptionKey }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  await pool.query("UPDATE credentials SET refresh_lease_until = clock_timestamp() - interval '1 minute' WHERE id = $1", [replaced.credentialId]);
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-b", encryptionKey }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");
  const stale = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-b", leaseEpoch: first.leaseEpoch + 1, credentialVersion: first.credentialVersion,
    accountGeneration: first.accountGeneration, outcome: "SUCCEEDED", accessToken: "stale-access", refreshToken: "stale-refresh", encryptionKey, keyId: "local-1",
  });
  assert.equal(stale.applied, false);
  const saved = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-a", leaseEpoch: first.leaseEpoch, credentialVersion: first.credentialVersion,
    accountGeneration: first.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "new-access", refreshToken: "new-refresh", encryptionKey, keyId: "local-1",
  });
  assert.equal(saved.applied, true);
  const current = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-c", encryptionKey });
  assert.equal(current.refreshToken, "new-refresh");
  await assert.rejects(() => commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-c", leaseEpoch: current.leaseEpoch, credentialVersion: current.credentialVersion,
    accountGeneration: current.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "captured-access", refreshToken: "captured-refresh", encryptionKey: "bad", keyId: "local-1",
  }));
  const retried = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-c", leaseEpoch: current.leaseEpoch, credentialVersion: current.credentialVersion,
    accountGeneration: current.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "captured-access", refreshToken: "captured-refresh", encryptionKey, keyId: "local-1",
  });
  assert.equal(retried.applied, true);

  const uncertainAccount = await verifiedAccount(pool, scopeId);
  const uncertain = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId: uncertainAccount, accessToken: "keep-access", refreshToken: "keep-refresh",
    encryptionKey, keyId: "local-1", capabilityVersion: "fixture-no-discovery", adapterVersion: "fixture-1",
  });
  const uncertainLease = await claimRefreshLease(pool, { credentialId: uncertain.credentialId, scopeId, workerId: "worker-d", encryptionKey });
  await commitRefresh(pool, {
    credentialId: uncertain.credentialId, scopeId, workerId: "worker-d", leaseEpoch: uncertainLease.leaseEpoch, credentialVersion: uncertainLease.credentialVersion,
    accountGeneration: uncertainLease.accountGeneration, outcome: "UNCERTAIN", encryptionKey, keyId: "local-1",
  });
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: uncertain.credentialId, scopeId, workerId: "worker-e", encryptionKey }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");
  const status = await pool.query("SELECT connection_status FROM scope_accounts WHERE id = $1", [uncertainAccount]);
  assert.equal(status.rows[0].connection_status, "REAUTH_REQUIRED");
  const rejectedAccount = await verifiedAccount(pool, scopeId);
  const rejected = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId: rejectedAccount, accessToken: "reject-access", refreshToken: "reject-refresh",
    encryptionKey, keyId: "local-1", capabilityVersion: "fixture-no-impressions", adapterVersion: "fixture-1",
  });
  const rejectedLease = await claimRefreshLease(pool, { credentialId: rejected.credentialId, scopeId, workerId: "worker-r", encryptionKey });
  await commitRefresh(pool, {
    credentialId: rejected.credentialId, scopeId, workerId: "worker-r", leaseEpoch: rejectedLease.leaseEpoch, credentialVersion: rejectedLease.credentialVersion,
    accountGeneration: rejectedLease.accountGeneration, outcome: "REJECTED", encryptionKey, keyId: "local-1",
  });
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: rejected.credentialId, scopeId, workerId: "worker-r2", encryptionKey }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");

  const postId = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, discovered_at, metadata_source) VALUES ($1, $2, $3, 'post-1', clock_timestamp(), 'OFFICIAL_API')", [postId, scopeId, accountId]);
  const fenced = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-f", encryptionKey });
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId });
  const late = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-f", leaseEpoch: fenced.leaseEpoch, credentialVersion: fenced.credentialVersion,
    accountGeneration: fenced.accountGeneration, outcome: "SUCCEEDED", accessToken: "revived", refreshToken: "revived", encryptionKey, keyId: "local-1",
  });
  assert.equal(late.applied, false);
  const kept = await pool.query("SELECT connection_status, (SELECT count(*) FROM posts WHERE account_id = scope_accounts.id) AS posts FROM scope_accounts WHERE id = $1", [accountId]);
  assert.equal(kept.rows[0].connection_status, "DISCONNECTED");
  assert.equal(Number(kept.rows[0].posts), 1);
  await assert.rejects(
    () => storeOfficialCredential(pool, { actorUserId: member, scopeId, accountId, accessToken: "no", refreshToken: "no", encryptionKey, keyId: "local-1", capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [scopeId, admin]);
  await assert.rejects(
    () => storeOfficialCredential(pool, { actorUserId: admin, scopeId, accountId, accessToken: "late", refreshToken: "late", encryptionKey, keyId: "local-1", capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" }),
    (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE",
  );
  await pool.query("DELETE FROM memberships WHERE scope_id = $1 AND user_id = $2", [scopeId, admin]);
  await pool.query("DELETE FROM users WHERE id = $1", [admin]);
  const grant = await pool.query("SELECT granted_by_user_id, access_ciphertext IS NOT NULL AS present FROM credentials WHERE id = $1", [replaced.credentialId]);
  assert.equal(grant.rows[0].granted_by_user_id, null);
  assert.equal(grant.rows[0].present, true);
  const manualId = randomUUID();
  await pool.query(
    `INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since)
     VALUES ($1, $2, 'x', '@manual', 'UNVERIFIED', 'MANUAL_ONLY', $3)`,
    [manualId, scopeId, "2026-10-07T00:00:00.000Z"],
  );
  const health = await listAccountHealth(pool, { actorUserId: member, scopeId });
  assert.equal(health.find((item) => item.accountId === manualId)?.collectionMode, "manual");
  assert.equal(health.find((item) => item.accountId === uncertainAccount)?.credentialHealth, "REAUTH");
  assert.equal(health.every((item) => item.allowedActions.includes("manage_connector")), false);
  assert.equal(JSON.stringify(health).includes("captured-access"), false);
  assert.equal(JSON.stringify(health).includes("ciphertext"), false);
  await pool.end();
});

test("discovery commits are idempotent and failed collection stores no zeros", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner-2", "owner2@example.com");
  const member = await user(pool, "member-2", "member2@example.com");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Beta" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  const accountId = await verifiedAccount(pool, scopeId);
  const stored = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId, accessToken: "access", refreshToken: "refresh",
    encryptionKey, keyId: "local-1", capabilityVersion: "fixture-no-impressions", adapterVersion: "fixture-1",
  });
  const observedAt = new Date("2026-10-07T01:00:00.000Z");
  const collectedAt = new Date("2026-10-07T01:00:01.000Z");
  const metrics = [
    { name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value: "0" },
    { name: "impressions", availability: "NOT_RETURNED" as const, quality: "EXACT" as const, value: null },
  ];
  await assert.rejects(() => commitDiscoveryPage(pool, {
    actorUserId: owner, scopeId, accountId, bindingId: stored.bindingId, generation: 1, pageCursor: null, nextCursor: "p2",
    posts: [{ externalPostId: "one", publishedAt: observedAt, observedAt, collectedAt, observationKey: "obs-1", metrics }],
    beforeCheckpoint: () => { throw new Error("fail before checkpoint"); },
  }));
  const rolled = await pool.query("SELECT count(*)::int AS count FROM post_snapshots");
  assert.equal(rolled.rows[0].count, 0);
  const first = await commitDiscoveryPage(pool, {
    actorUserId: owner, scopeId, accountId, bindingId: stored.bindingId, generation: 1, pageCursor: null, nextCursor: "p2",
    posts: [
      { externalPostId: "one", publishedAt: observedAt, observedAt, collectedAt, observationKey: "obs-1", metrics },
      { externalPostId: "one", publishedAt: observedAt, observedAt, collectedAt, observationKey: "obs-1", metrics },
    ],
  });
  await assert.rejects(
    () => commitDiscoveryPage(pool, { actorUserId: owner, scopeId, accountId, bindingId: stored.bindingId, generation: 1, pageCursor: null, nextCursor: "p2", posts: [{ externalPostId: "one", publishedAt: observedAt, observedAt, collectedAt, observationKey: "obs-1", metrics }] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  const postId = first.postIds[0];
  if (!postId) throw new Error("missing post");
  const snapshots = await pool.query("SELECT count(*)::int AS count, max(likes)::text AS likes, max(impressions)::text AS impressions FROM post_snapshots");
  assert.equal(snapshots.rows[0].count, 1);
  assert.equal(snapshots.rows[0].likes, "0");
  assert.equal(snapshots.rows[0].impressions, null);
  await assert.rejects(
    () => commitDiscoveryPage(pool, { actorUserId: owner, scopeId, accountId, bindingId: stored.bindingId, generation: 1, pageCursor: "p9", nextCursor: "p10", posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  await commitDiscoveryPage(pool, {
    workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, pageCursor: "p2", nextCursor: "end",
    posts: [{ externalPostId: "two", publishedAt: null, observedAt, collectedAt, observationKey: "obs-2", metrics: [{ name: "impressions", availability: "PRESENT", quality: "APPROXIMATE", display: "1.2K" }] }],
  });
  const approximate = await pool.query("SELECT impressions::text AS impressions, metric_metadata -> 'impressions' ->> 'display' AS display FROM post_snapshots WHERE observation_key = 'obs-2'");
  assert.equal(approximate.rows[0].impressions, null);
  assert.equal(approximate.rows[0].display, "1.2K");
  const failure = await recordCollectionFailure(pool, { workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, status: 429, retryAfterSeconds: 8, idempotencyKey: "fail-429" });
  assert.equal(failure.kind, "THROTTLE");
  assert.equal(failure.retryAfterMs, 8000);
  const zeros = await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE observation_key LIKE 'fail%'");
  assert.equal(zeros.rows[0].count, 0);
  await recordCollectionFailure(pool, { workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, status: 404, postId, idempotencyKey: "fail-404" });
  const deleted = await pool.query("SELECT deletion_state FROM posts WHERE id = $1", [postId]);
  assert.equal(deleted.rows[0].deletion_state, "DELETED");
  await recordCollectionFailure(pool, { workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, status: 403, idempotencyKey: "fail-403" });
  const reauth = await pool.query("SELECT connection_status FROM scope_accounts WHERE id = $1", [accountId]);
  assert.equal(reauth.rows[0].connection_status, "REAUTH_REQUIRED");
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId });
  await assert.rejects(
    () => recordCollectionFailure(pool, { workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, status: 500, idempotencyKey: "fail-late" }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.throws(() => rejectInvalidAttribution("manual", "OFFICIAL_API"), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
  const original = await pool.query("SELECT id, likes::text AS likes FROM post_snapshots WHERE observation_key = 'obs-1'");
  await assert.rejects(() => appendSnapshotCorrection(pool, {
    actorUserId: owner, scopeId, accountId, bindingId: stored.bindingId, postId, supersedesSnapshotId: original.rows[0].id,
    observedAt, collectedAt, observationKey: "obs-1-correction", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "4" }],
  }), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
  const unchanged = await pool.query("SELECT likes::text AS likes FROM post_snapshots WHERE id = $1", [original.rows[0].id]);
  assert.equal(unchanged.rows[0].likes, "0");
  await assert.rejects(
    () => commitDiscoveryPage(pool, { actorUserId: member, scopeId, accountId, bindingId: stored.bindingId, generation: 2, pageCursor: "end", nextCursor: "next", posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await pool.end();
});
