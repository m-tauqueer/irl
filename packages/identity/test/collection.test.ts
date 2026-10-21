import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { inspect } from "node:util";
import { readFileSync } from "node:fs";
import { CredentialKeyring, credentialKeyring as ring, openCredential, sealCredential, type CredentialBinding } from "../src/crypto.js";
import { ContractError } from "@ca/contracts";
import {
  claimRefreshLease,
  commitDiscoveryPage,
  commitRefresh,
  resetDiscoveryCheckpoint,
  createWorkspace,
  credentialKeyring,
  encryptString,
  reencryptCredentials,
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
const keyring = credentialKeyring({ activeKeyId: "local-1", activeKey: encryptionKey });
// Same key id, different key material: a wrong key.
const otherKeyring = credentialKeyring({ activeKeyId: "local-1", activeKey: otherKey });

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

function officialKey(scopeId: string, accountId: string, key: string): string {
  return createHash("sha256").update(JSON.stringify(["official", scopeId, accountId, key])).digest("hex");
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
    keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  assert.equal(stored.credentialVersion, 1);
  const raw = await pool.query("SELECT access_ciphertext, granted_by_user_id, encryption_key_version FROM credentials WHERE id = $1", [stored.credentialId]);
  assert.equal(raw.rows[0].encryption_key_version, "local-1");
  assert.equal(raw.rows[0].granted_by_user_id, admin);
  assert.equal(Buffer.from(raw.rows[0].access_ciphertext).includes(Buffer.from("access-secret")), false);
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: stored.credentialId, scopeId, workerId: "worker-a", keyring: otherKeyring }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED" && !error.message.includes("access-secret"),
  );
  await pool.query("UPDATE credentials SET refresh_ciphertext = set_byte(refresh_ciphertext, 20, get_byte(refresh_ciphertext, 20) # 1) WHERE id = $1", [stored.credentialId]);
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: stored.credentialId, scopeId, workerId: "worker-a", keyring }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED",
  );
  const replaced = await storeOfficialCredential(pool, {
    actorUserId: admin, scopeId, accountId, accessToken: "access-secret", refreshToken: "refresh-secret",
    keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  const first = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-a", keyring });
  assert.equal(first.refreshToken, "refresh-secret");
  await assert.rejects(
    () => claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-b", keyring }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  await pool.query("UPDATE credentials SET refresh_lease_until = clock_timestamp() - interval '1 minute' WHERE id = $1", [replaced.credentialId]);
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-b", keyring }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");
  const stale = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-b", leaseEpoch: first.leaseEpoch + 1, credentialVersion: first.credentialVersion,
    accountGeneration: first.accountGeneration, outcome: "SUCCEEDED", accessToken: "stale-access", refreshToken: "stale-refresh", keyring,
  });
  assert.equal(stale.applied, false);
  const saved = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-a", leaseEpoch: first.leaseEpoch, credentialVersion: first.credentialVersion,
    accountGeneration: first.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "new-access", refreshToken: "new-refresh", keyring,
  });
  assert.equal(saved.applied, true);
  const current = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-c", keyring });
  assert.equal(current.refreshToken, "new-refresh");
  await assert.rejects(() => commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-c", leaseEpoch: current.leaseEpoch, credentialVersion: current.credentialVersion,
    accountGeneration: current.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "", refreshToken: "captured-refresh", keyring,
  }));
  const retried = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-c", leaseEpoch: current.leaseEpoch, credentialVersion: current.credentialVersion,
    accountGeneration: current.accountGeneration, outcome: "PERSIST_CAPTURED", accessToken: "captured-access", refreshToken: "captured-refresh", keyring,
  });
  assert.equal(retried.applied, true);

  const uncertainAccount = await verifiedAccount(pool, scopeId);
  const uncertain = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId: uncertainAccount, accessToken: "keep-access", refreshToken: "keep-refresh",
    keyring, capabilityVersion: "fixture-no-discovery", adapterVersion: "fixture-1",
  });
  const uncertainLease = await claimRefreshLease(pool, { credentialId: uncertain.credentialId, scopeId, workerId: "worker-d", keyring });
  await commitRefresh(pool, {
    credentialId: uncertain.credentialId, scopeId, workerId: "worker-d", leaseEpoch: uncertainLease.leaseEpoch, credentialVersion: uncertainLease.credentialVersion,
    accountGeneration: uncertainLease.accountGeneration, outcome: "UNCERTAIN", keyring,
  });
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: uncertain.credentialId, scopeId, workerId: "worker-e", keyring }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");
  const status = await pool.query("SELECT connection_status FROM scope_accounts WHERE id = $1", [uncertainAccount]);
  assert.equal(status.rows[0].connection_status, "REAUTH_REQUIRED");
  const rejectedAccount = await verifiedAccount(pool, scopeId);
  const rejected = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId: rejectedAccount, accessToken: "reject-access", refreshToken: "reject-refresh",
    keyring, capabilityVersion: "fixture-no-impressions", adapterVersion: "fixture-1",
  });
  const rejectedLease = await claimRefreshLease(pool, { credentialId: rejected.credentialId, scopeId, workerId: "worker-r", keyring });
  await commitRefresh(pool, {
    credentialId: rejected.credentialId, scopeId, workerId: "worker-r", leaseEpoch: rejectedLease.leaseEpoch, credentialVersion: rejectedLease.credentialVersion,
    accountGeneration: rejectedLease.accountGeneration, outcome: "REJECTED", keyring,
  });
  await assert.rejects(() => claimRefreshLease(pool, { credentialId: rejected.credentialId, scopeId, workerId: "worker-r2", keyring }), (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED");

  const postId = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, discovered_at, metadata_source) VALUES ($1, $2, $3, 'post-1', clock_timestamp(), 'OFFICIAL_API')", [postId, scopeId, accountId]);
  const fenced = await claimRefreshLease(pool, { credentialId: replaced.credentialId, scopeId, workerId: "worker-f", keyring });
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId });
  const late = await commitRefresh(pool, {
    credentialId: replaced.credentialId, scopeId, workerId: "worker-f", leaseEpoch: fenced.leaseEpoch, credentialVersion: fenced.credentialVersion,
    accountGeneration: fenced.accountGeneration, outcome: "SUCCEEDED", accessToken: "revived", refreshToken: "revived", keyring,
  });
  assert.equal(late.applied, false);
  const kept = await pool.query("SELECT connection_status, (SELECT count(*) FROM posts WHERE account_id = scope_accounts.id) AS posts FROM scope_accounts WHERE id = $1", [accountId]);
  assert.equal(kept.rows[0].connection_status, "DISCONNECTED");
  assert.equal(Number(kept.rows[0].posts), 1);
  await assert.rejects(
    () => storeOfficialCredential(pool, { actorUserId: member, scopeId, accountId, accessToken: "no", refreshToken: "no", keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [scopeId, admin]);
  await assert.rejects(
    () => storeOfficialCredential(pool, { actorUserId: admin, scopeId, accountId, accessToken: "late", refreshToken: "late", keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1" }),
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
    keyring, capabilityVersion: "fixture-no-impressions", adapterVersion: "fixture-1",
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
  const approximate = await pool.query("SELECT impressions::text AS impressions, metric_metadata -> 'impressions' ->> 'display' AS display FROM post_snapshots WHERE observation_key = $1", [officialKey(scopeId, accountId, "obs-2")]);
  assert.equal(approximate.rows[0].impressions, null);
  assert.equal(approximate.rows[0].display, "1.2K");
  const failure = await recordCollectionFailure(pool, { workerId: "worker", scopeId, accountId, bindingId: stored.bindingId, generation: 1, status: 429, retryAfterSeconds: 8, idempotencyKey: "fail-429" });
  assert.equal(failure.kind, "THROTTLE");
  assert.equal(failure.retryAfterMs, 8000);
  const zeros = await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE collection_run_id IN (SELECT id FROM collection_runs WHERE state = 'FAILED')");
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
  const original = await pool.query("SELECT id, likes::text AS likes FROM post_snapshots WHERE observation_key = $1", [officialKey(scopeId, accountId, "obs-1")]);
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

test("credential ciphertext is bound to its row, field and version, and survives key rotation", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner-3", "owner3@example.com");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Gamma" })).scopeId;
  const key1 = Buffer.alloc(32, 21).toString("base64");
  const key2 = Buffer.alloc(32, 22).toString("base64");
  const k1 = credentialKeyring({ activeKeyId: "k1", activeKey: key1 });
  const rotated = credentialKeyring({ activeKeyId: "k2", activeKey: key2, previousKeys: `k1:${key1}` });
  const k2Only = credentialKeyring({ activeKeyId: "k2", activeKey: key2 });
  const store = async (accessToken: string, refreshToken: string) => storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId: await verifiedAccount(pool, scopeId), accessToken, refreshToken,
    keyring: k1, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  const release = (id: string) => pool.query("UPDATE credentials SET refresh_lease_owner = NULL, refresh_lease_until = NULL WHERE id = $1", [id]);
  const claim = (id: string, ring = k1) => claimRefreshLease(pool, { credentialId: id, scopeId, workerId: `worker-${randomUUID()}`, keyring: ring });
  const reauth = (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED" && !error.message.includes("refresh-");
  const one = await store("access-one", "refresh-one");
  const two = await store("access-two", "refresh-two");

  // Version read: the row names its key id, envelope and credential version; the envelope carries no plaintext.
  const row = await pool.query("SELECT encryption_key_version, envelope_version, credential_version, access_ciphertext, refresh_ciphertext FROM credentials WHERE id = $1", [one.credentialId]);
  assert.deepEqual([row.rows[0].encryption_key_version, row.rows[0].envelope_version, row.rows[0].credential_version], ["k1", 2, 1]);
  assert.equal(row.rows[0].access_ciphertext[0], 2);
  assert.equal(Buffer.from(row.rows[0].refresh_ciphertext).includes(Buffer.from("refresh-one")), false);
  assert.equal((await claim(one.credentialId)).refreshToken, "refresh-one");
  await release(one.credentialId);

  // A ciphertext moved to another row, another field, another version, or a mislabelled envelope fails closed.
  const original = await pool.query("SELECT refresh_ciphertext FROM credentials WHERE id = $1", [two.credentialId]);
  await pool.query("UPDATE credentials SET refresh_ciphertext = (SELECT refresh_ciphertext FROM credentials WHERE id = $2) WHERE id = $1", [two.credentialId, one.credentialId]);
  await assert.rejects(() => claim(two.credentialId), reauth);
  await pool.query("UPDATE credentials SET refresh_ciphertext = $2 WHERE id = $1", [two.credentialId, original.rows[0].refresh_ciphertext]);
  await pool.query("UPDATE credentials SET refresh_ciphertext = access_ciphertext WHERE id = $1", [one.credentialId]);
  await assert.rejects(() => claim(one.credentialId), reauth);
  await pool.query("UPDATE credentials SET refresh_ciphertext = $2 WHERE id = $1", [one.credentialId, row.rows[0].refresh_ciphertext]);
  for (const [sql, undo] of [
    ["UPDATE credentials SET credential_version = 2 WHERE id = $1", "UPDATE credentials SET credential_version = 1 WHERE id = $1"],
    ["UPDATE credentials SET envelope_version = 1 WHERE id = $1", "UPDATE credentials SET envelope_version = 2 WHERE id = $1"],
    ["UPDATE credentials SET encryption_key_version = 'k2' WHERE id = $1", "UPDATE credentials SET encryption_key_version = 'k1' WHERE id = $1"],
  ] as const) {
    await pool.query(sql, [one.credentialId]);
    await assert.rejects(() => claim(one.credentialId, rotated), reauth);
    await pool.query(undo, [one.credentialId]);
  }
  // A retired key that is no longer in the keyring cannot decrypt.
  await assert.rejects(() => claim(one.credentialId, k2Only), reauth);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM credentials WHERE refresh_lease_owner IS NOT NULL")).rows[0].count, 0);

  // Rotation: the previous key still decrypts, the active key encrypts the refreshed secret under the next version.
  const lease = await claim(one.credentialId, rotated);
  assert.equal(lease.refreshToken, "refresh-one");
  const committed = await commitRefresh(pool, {
    credentialId: one.credentialId, scopeId, workerId: (await pool.query("SELECT refresh_lease_owner FROM credentials WHERE id = $1", [one.credentialId])).rows[0].refresh_lease_owner,
    leaseEpoch: lease.leaseEpoch, credentialVersion: lease.credentialVersion, accountGeneration: lease.accountGeneration,
    outcome: "SUCCEEDED", accessToken: "access-one-b", refreshToken: "refresh-one-b", keyring: rotated,
  });
  assert.equal(committed.applied, true);
  const refreshed = await pool.query("SELECT encryption_key_version, credential_version FROM credentials WHERE id = $1", [one.credentialId]);
  assert.deepEqual([refreshed.rows[0].encryption_key_version, refreshed.rows[0].credential_version], ["k2", 2]);
  assert.equal((await claim(one.credentialId, k2Only)).refreshToken, "refresh-one-b");
  await release(one.credentialId);

  // A legacy row written before envelopes has no binding, so collectors refuse it until it is re-encrypted.
  const legacy = await store("access-legacy", "refresh-legacy");
  await pool.query(
    "UPDATE credentials SET access_ciphertext = $2, refresh_ciphertext = $3, envelope_version = 1, encryption_key_version = 'k1' WHERE id = $1",
    [legacy.credentialId, encryptString(key1, "access-legacy"), encryptString(key1, "refresh-legacy")],
  );
  await assert.rejects(() => claim(legacy.credentialId, rotated), reauth);
  // A tampered row is counted and left untouched by re-encryption.
  const tampered = await store("access-bad", "refresh-bad");
  await pool.query("UPDATE credentials SET access_ciphertext = set_byte(access_ciphertext, 40, get_byte(access_ciphertext, 40) # 1) WHERE id = $1", [tampered.credentialId]);

  // A row held by an in-flight refresh is skipped and still reported as remaining.
  const holder = await pool.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT id FROM credentials WHERE id = $1 FOR UPDATE", [two.credentialId]);
  assert.deepEqual(await reencryptCredentials(pool, { keyring: rotated, workerId: "rotation", batchSize: 1 }), { reencrypted: 1, failed: 1, remaining: 2 });
  await holder.query("COMMIT");
  holder.release();
  // Re-encryption moves every readable row to the active key and envelope, keeping plaintext and version.
  const result = await reencryptCredentials(pool, { keyring: rotated, workerId: "rotation", batchSize: 1 });
  assert.deepEqual(result, { reencrypted: 1, failed: 1, remaining: 1 });
  const keys = await pool.query("SELECT id, encryption_key_version, envelope_version, credential_version FROM credentials ORDER BY id");
  for (const item of keys.rows) {
    if (item.id === tampered.credentialId) assert.deepEqual([item.encryption_key_version, item.envelope_version], ["k1", 2]);
    else assert.deepEqual([item.encryption_key_version, item.envelope_version], ["k2", 2]);
  }
  assert.equal(keys.rows.find((item) => item.id === legacy.credentialId)!.credential_version, 1);
  assert.equal((await claim(legacy.credentialId, k2Only)).refreshToken, "refresh-legacy");
  assert.equal((await claim(two.credentialId, k2Only)).refreshToken, "refresh-two");
  assert.deepEqual(await reencryptCredentials(pool, { keyring: rotated, workerId: "rotation" }), { reencrypted: 0, failed: 1, remaining: 1 });
  const audited = await pool.query("SELECT count(*)::int AS count, min(worker_id) AS worker FROM audit_events WHERE action = 'credential.reencrypt'");
  assert.deepEqual(audited.rows[0], { count: 2, worker: "rotation" });

  // Key material never appears when a keyring is serialized, inspected, or rejected.
  for (const text of [JSON.stringify(rotated), inspect(rotated), String(rotated)]) {
    assert.equal(text.includes(key1) || text.includes(key2), false);
  }
  assert.throws(() => credentialKeyring({ activeKeyId: "k3", activeKey: key2, previousKeys: `k3:${key1}` }), (error: unknown) => error instanceof Error && !error.message.includes(key1));
  assert.throws(() => credentialKeyring({ activeKeyId: "k3", activeKey: "short" }), (error: unknown) => error instanceof Error && !error.message.includes("short"));
  await pool.end();
});

test("each bound field of a credential envelope is authenticated", () => {
  const keyring = ring({ activeKeyId: "k1", activeKey: Buffer.alloc(32, 31).toString("base64") });
  const binding: CredentialBinding = { scopeId: randomUUID(), accountId: randomUUID(), credentialId: randomUUID(), provider: "x", credentialVersion: 3, field: "refresh" };
  const sealed = sealCredential(keyring, binding, "secret-value");
  const stored = { envelopeVersion: 2, keyId: "k1" };
  assert.equal(openCredential(keyring, binding, sealed, stored), "secret-value");
  for (const changed of [
    { scopeId: randomUUID() }, { accountId: randomUUID() }, { credentialId: randomUUID() }, { provider: "linkedin" }, { credentialVersion: 4 }, { field: "access" as const },
  ]) {
    assert.throws(() => openCredential(keyring, { ...binding, ...changed }, sealed, stored), (error: unknown) => error instanceof Error && !error.message.includes("secret-value"));
  }
  // Fresh nonce per seal; truncated and relabelled envelopes fail closed.
  assert.notDeepEqual(sealCredential(keyring, binding, "secret-value"), sealed);
  assert.throws(() => openCredential(keyring, binding, sealed.subarray(0, 20), stored));
  assert.throws(() => openCredential(keyring, binding, sealed, { envelopeVersion: 3, keyId: "k1" }));
  assert.throws(() => openCredential(keyring, binding, sealed, { envelopeVersion: 1, keyId: "k1" }), /re-encrypted/);
  assert.throws(() => openCredential(keyring, binding, sealed, { envelopeVersion: 1, keyId: "k1" }, { allowLegacy: true }));
  // The constructor validates ids and key length itself, and exposes no key accessor.
  const key = Buffer.alloc(32, 32);
  for (const [id, material] of [["bad id", key], ["x".repeat(65), key], ["short", Buffer.alloc(16)]] as const) {
    assert.throws(() => new CredentialKeyring(id, new Map([[id, material]])), /keyring is invalid/);
  }
  assert.throws(() => new CredentialKeyring("missing", new Map([["k1", key]])), /keyring is invalid/);
  assert.equal("key" in keyring, false);
  assert.equal(Object.values(keyring).some((value) => Buffer.isBuffer(value)), false);
  // Short-lived attempt secrets sealed before a rotation still open afterwards.
  const before = ring({ activeKeyId: "old", activeKey: Buffer.alloc(32, 41).toString("base64") });
  const attempt = before.sealAttemptSecret("pkce-verifier");
  const after = ring({ activeKeyId: "new", activeKey: Buffer.alloc(32, 42).toString("base64"), previousKeys: `old:${Buffer.alloc(32, 41).toString("base64")}` });
  assert.equal(after.openAttemptSecret(attempt), "pkce-verifier");
  assert.throws(() => ring({ activeKeyId: "new", activeKey: Buffer.alloc(32, 42).toString("base64") }).openAttemptSecret(attempt), /cannot be opened/);
});

test("discovery replays, out-of-order results and duplicate source keys never duplicate or skip", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner-4", "owner4@example.com");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Delta" })).scopeId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: owner, name: "Epsilon" })).scopeId;
  const accountId = await verifiedAccount(pool, scopeId);
  const otherAccount = await verifiedAccount(pool, otherScope);
  const credential = async (scope: string, account: string) => storeOfficialCredential(pool, {
    actorUserId: owner, scopeId: scope, accountId: account, accessToken: "access", refreshToken: "refresh",
    keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  const { bindingId } = await credential(scopeId, accountId);
  const other = await credential(otherScope, otherAccount);
  const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 9, 8, hour, minute));
  const likes = (value: string) => [{ name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value }];
  const item = (externalPostId: string, observationKey: string, hour: number, value: string, publishedHour = 1) => ({
    externalPostId, publishedAt: at(publishedHour) as Date | null, observedAt: at(hour), collectedAt: at(hour, 1), observationKey, metrics: likes(value),
  });
  const page = (pageCursor: string | null, nextCursor: string, posts: ReturnType<typeof item>[], extra: { beforeCheckpoint?: () => void } = {}) =>
    commitDiscoveryPage(pool, { workerId: "worker", scopeId, accountId, bindingId, generation: 1, pageCursor, nextCursor, posts, ...extra });
  const conflict = (error: unknown) => error instanceof ContractError && error.code === "CONFLICT";
  const counts = async () => (await pool.query(
    `SELECT (SELECT count(*)::int FROM posts WHERE account_id = $1) AS posts,
            (SELECT count(*)::int FROM post_snapshots WHERE account_id = $1) AS snapshots,
            (SELECT count(*)::int FROM collection_runs WHERE account_id = $1 AND trigger = 'DISCOVERY') AS runs,
            (SELECT discovery_checkpoint ->> 'nextCursor' FROM scope_accounts WHERE id = $1) AS cursor`,
    [accountId],
  )).rows[0];

  // Fail between fetch and write: an invalid second result rolls back the whole page, including the first post.
  await assert.rejects(() => page(null, "p2", [item("a", "a@3", 3, "5"), { ...item("b", "b@3", 3, "1"), collectedAt: at(2) }]));
  assert.deepEqual(await counts(), { posts: 0, snapshots: 0, runs: 0, cursor: null });
  // Fail between write and checkpoint: nothing from the page survives.
  await assert.rejects(() => page(null, "p2", [item("a", "a@3", 3, "5")], { beforeCheckpoint: () => { throw new Error("crash before checkpoint"); } }));
  assert.deepEqual(await counts(), { posts: 0, snapshots: 0, runs: 0, cursor: null });

  // Out-of-order pages: page 2 arriving before page 1 is refused, then accepted in order.
  await assert.rejects(() => page("p2", "p3", [item("c", "c@4", 4, "2")]), conflict);
  assert.deepEqual(await counts(), { posts: 0, snapshots: 0, runs: 0, cursor: null });
  await page(null, "p2", [item("a", "a@3", 3, "5"), item("b", "b@3", 3, "1")]);
  // Fail after checkpoint (lost acknowledgement): the retried page is refused and duplicates nothing.
  await assert.rejects(() => page(null, "p2", [item("a", "a@3", 3, "5"), item("b", "b@3", 3, "1")]), conflict);
  // Two workers racing the same page: one commits, one is refused.
  const raced = await Promise.allSettled([page("p2", "p3", [item("c", "c@4", 4, "2")]), page("p2", "p3", [item("c", "c@4", 4, "2")])]);
  assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(raced.filter((result) => result.status === "rejected" && conflict(result.reason)).length, 1);
  assert.deepEqual(await counts(), { posts: 3, snapshots: 3, runs: 2, cursor: "p3" });

  // Out-of-order observations: an older reading of post a arrives after a newer one.
  await page("p3", "p4", [item("a", "a@5", 5, "9")]);
  await page("p4", "p5", [item("a", "a@2", 2, "4")]);
  const series = await pool.query(
    "SELECT observed_at, likes::text AS likes FROM post_snapshots WHERE post_id = (SELECT id FROM posts WHERE account_id = $1 AND external_post_id = 'a') ORDER BY observed_at",
    [accountId],
  );
  assert.deepEqual(series.rows.map((row) => [row.observed_at.getUTCHours(), row.likes]), [[2, "4"], [3, "5"], [5, "9"]]);
  const discovered = await pool.query("SELECT discovered_at, published_at FROM posts WHERE account_id = $1 AND external_post_id = 'a'", [accountId]);
  assert.equal(discovered.rows[0].discovered_at.getTime(), at(2).getTime());
  assert.equal(discovered.rows[0].published_at.getTime(), at(1).getTime());

  // Duplicate source keys: identical replays inside a page are one snapshot; a reused key with other content fails the page.
  await page("p5", "p6", [item("d", "d@6", 6, "3"), item("d", "d@6", 6, "3")]);
  await assert.rejects(() => page("p6", "p7", [item("e", "e@7", 7, "1"), item("e", "e@7", 7, "2")]), conflict);
  await assert.rejects(() => page("p6", "p7", [item("a", "a@3", 3, "6")]), conflict);
  await assert.rejects(() => page("p6", "p7", [item("b", "a@3", 3, "5")]), conflict);
  assert.deepEqual(await counts(), { posts: 4, snapshots: 6, runs: 5, cursor: "p6" });
  // An identical key from another account or scope is a different observation.
  await commitDiscoveryPage(pool, { workerId: "worker", scopeId: otherScope, accountId: otherAccount, bindingId: other.bindingId, generation: 1, pageCursor: null, nextCursor: "q2", posts: [item("a", "a@3", 3, "5")] });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE account_id = $1", [otherAccount])).rows[0].count, 1);
  // A page that crosses the cutoff commits its eligible results, skips the older ones, and advances.
  const crossing = await page("p6", "p7", [item("f", "f@8", 8, "1"), { ...item("old", "old@8", 8, "1"), publishedAt: new Date("2026-10-06T00:00:00.000Z") }]);
  assert.equal(crossing.skippedBeforeCutoff, 1);
  assert.deepEqual((await pool.query("SELECT result_counts FROM collection_runs WHERE id = $1", [crossing.runId])).rows[0].result_counts, { posts: 1, skippedBeforeCutoff: 1, skippedInactive: 0 });
  assert.deepEqual(await counts(), { posts: 5, snapshots: 7, runs: 6, cursor: "p7" });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM posts WHERE external_post_id = 'old'")).rows[0].count, 0);

  // A missing publication time is filled later and never erased; a provider time replaces a self-reported one.
  await page("p7", "p8", [{ ...item("g", "g@9", 9, "1"), publishedAt: null }]);
  await page("p8", "p9", [{ ...item("g", "g@10", 10, "2"), publishedAt: at(4) }]);
  await page("p9", "p10", [{ ...item("g", "g@11", 11, "3"), publishedAt: null }]);
  assert.equal((await pool.query("SELECT published_at FROM posts WHERE account_id = $1 AND external_post_id = 'g'", [accountId])).rows[0].published_at.getTime(), at(4).getTime());
  // A self-reported post that later gained this external id (for example by a reviewed import) takes the provider time,
  // so an official observation earlier than the self-reported date is accepted instead of wedging the page.
  await pool.query(
    "INSERT INTO posts (id, scope_id, account_id, external_post_id, manual_dedup_key, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, 'm', 'm', $4, $4, 'MANUAL')",
    [randomUUID(), scopeId, accountId, at(12)],
  );
  await page("p10", "p11", [{ ...item("m", "m@6", 6, "7"), publishedAt: at(5) }]);
  const manual = await pool.query("SELECT published_at, discovered_at, metadata_source FROM posts WHERE account_id = $1 AND external_post_id = 'm'", [accountId]);
  assert.deepEqual([manual.rows[0].published_at.getTime(), manual.rows[0].discovered_at.getTime(), manual.rows[0].metadata_source], [at(5).getTime(), at(6).getTime(), "MANUAL"]);
  // An observation before a stored publication time is refused without a database error.
  await assert.rejects(
    () => page("p11", "p12", [{ ...item("g", "g@3", 3, "0"), publishedAt: null }]),
    (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
  );

  // A provider cursor that loops back to an already committed page is a conflict, not a second run.
  await page("p11", "p2", []);
  await assert.rejects(() => page("p2", "p3", [item("c", "c@4", 4, "2")]), conflict);
  assert.equal((await counts()).cursor, "p2");

  // A later provider publication time never moves past an observation already stored for the post.
  await pool.query("UPDATE scope_accounts SET discovery_checkpoint = jsonb_set(discovery_checkpoint, '{nextCursor}', '\"p12\"') WHERE id = $1", [accountId]);
  await page("p12", "p13", [{ ...item("h", "h@3", 3, "1"), publishedAt: null }]);
  await page("p13", "p14", [{ ...item("h", "h@6", 6, "2"), publishedAt: at(5) }]);
  assert.equal((await pool.query("SELECT published_at FROM posts WHERE account_id = $1 AND external_post_id = 'h'", [accountId])).rows[0].published_at, null);

  // DELETED and MERGED posts keep their history and get no new observations; they are counted, deterministically.
  await pool.query("UPDATE posts SET deletion_state = 'DELETED' WHERE account_id = $1 AND external_post_id = 'b'", [accountId]);
  await pool.query("UPDATE posts SET deletion_state = 'MERGED' WHERE account_id = $1 AND external_post_id = 'c'", [accountId]);
  const before = await counts();
  const inactive = await page("p14", "p15", [item("b", "b@9", 9, "8"), item("c", "c@9", 9, "8"), item("d", "d@9", 9, "8")]);
  assert.deepEqual([inactive.skippedInactive, inactive.postIds.length], [2, 1]);
  assert.equal((await counts()).snapshots, before.snapshots + 1);

  // A new pass from the top of the list in the same generation gets fresh run keys; replayed results add nothing.
  const restarted = await resetDiscoveryCheckpoint(pool, { workerId: "worker", scopeId, accountId, bindingId, generation: 1 });
  assert.equal(restarted.pass, 1);
  const beforePass = await counts();
  await page(null, "p2", [item("a", "a@3", 3, "5"), item("i", "i@9", 9, "1")]);
  const afterPass = await counts();
  assert.deepEqual([afterPass.posts, afterPass.snapshots, afterPass.runs, afterPass.cursor], [beforePass.posts + 1, beforePass.snapshots + 1, beforePass.runs + 1, "p2"]);
  await assert.rejects(() => page(null, "p2", [item("a", "a@3", 3, "5")]), conflict);
  await pool.end();
});

test("the official key backfill migration matches the runtime key function", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner-5", "owner5@example.com");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Zeta" })).scopeId;
  const accountId = await verifiedAccount(pool, scopeId);
  const { bindingId } = await storeOfficialCredential(pool, {
    actorUserId: owner, scopeId, accountId, accessToken: "access", refreshToken: "refresh",
    keyring, capabilityVersion: "fixture-read-complete", adapterVersion: "fixture-1",
  });
  const observedAt = new Date("2026-10-08T03:00:00.000Z");
  const collectedAt = new Date("2026-10-08T03:01:00.000Z");
  const posts = (key: string) => [{ externalPostId: "raw", publishedAt: null, observedAt, collectedAt, observationKey: key, metrics: [{ name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value: "1" }] }];
  await commitDiscoveryPage(pool, { workerId: "worker", scopeId, accountId, bindingId, generation: 1, pageCursor: null, nextCursor: "p2", posts: posts("seed") });
  // Simulate rows written before keys were scoped: raw provider keys, including characters JSON escapes.
  const rawKeys = ["tweet:1:2026-10-08T03:00Z", "quote\"and\\slash/é", "line\nbreak\ttab\u0001"];
  const seed = await pool.query("SELECT * FROM post_snapshots WHERE account_id = $1", [accountId]);
  for (const [index, key] of rawKeys.entries()) {
    await pool.query(
      `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
       SELECT $1, scope_id, account_id, post_id, binding_id, collection_run_id, $2, observed_at + make_interval(mins => $3), collected_at + make_interval(mins => $3), measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes
       FROM post_snapshots WHERE id = $4`,
      [randomUUID(), key, index + 1, seed.rows[0].id],
    );
  }
  // A raw row whose hashed twin already exists is left as is instead of failing the migration.
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
     SELECT $1, scope_id, account_id, post_id, binding_id, collection_run_id, 'seed', observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes
     FROM post_snapshots WHERE id = $2`,
    [randomUUID(), seed.rows[0].id],
  );
  const migration = readFileSync(fileURLToPath(new URL("../../../database/prisma/migrations/20261221120000_official_observation_keys/migration.sql", import.meta.url)), "utf8");
  await pool.query(migration);
  for (const key of rawKeys) {
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE observation_key = $1", [officialKey(scopeId, accountId, key)])).rows[0].count, 1, JSON.stringify(key));
  }
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE observation_key = 'seed'")).rows[0].count, 1);
  // After the backfill a replayed result matches the migrated row instead of inserting a duplicate.
  const before = (await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count;
  await commitDiscoveryPage(pool, { workerId: "worker", scopeId, accountId, bindingId, generation: 1, pageCursor: "p2", nextCursor: "p3", posts: [{ ...posts(rawKeys[0]!)[0]!, observedAt: new Date(observedAt.getTime() + 60_000), collectedAt: new Date(collectedAt.getTime() + 60_000) }] });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count, before);
  await pool.end();
});
