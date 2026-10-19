import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { beginOAuthAttempt, createManualStub, createWorkspace, credentialKeyring, listAccountHealth, disconnectVerifiedAccount, addManualObservation, createManualPost, saveXLogin } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const encryptionKey = Buffer.alloc(32, 9).toString("base64");
const keyring = credentialKeyring({ activeKeyId: "local-1", activeKey: encryptionKey });

test("X login is saved on the chosen manual row and does not read the profile", async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "irl_xlogin" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "irl_xlogin"`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = "/irl_xlogin";
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  const owner = randomUUID();
  const sessionId = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'xlogin', 'xlogin@example.com', 'example.com')", [owner]);
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "X" })).scopeId;
  const first = (await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "TauqueerCodes" })).accountId;
  const second = (await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "TauqueerCodes" })).accountId;
  const started = await beginOAuthAttempt(pool, { actorUserId: owner, sessionId, scopeId, provider: "x", intendedAccountId: first, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey });
  const called: string[] = [];
  const saved = await saveXLogin(pool, {
    state: started.state, code: "auth-code", actorUserId: owner, sessionId, clientId: "client", clientSecret: "secret",
    redirectUri: "http://localhost:3000/api/v1/oauth/callback", keyring,
    fetchImpl: async (resource) => {
      called.push(String(resource));
      return new Response(JSON.stringify({ access_token: "access-token", refresh_token: "refresh-token" }), { status: 200 });
    },
  });
  assert.deepEqual(called, ["https://api.x.com/2/oauth2/token"]);
  assert.equal(saved.accountId, first);
  const health = await listAccountHealth(pool, { actorUserId: owner, scopeId });
  const chosen = health.find((account) => account.accountId === first);
  const other = health.find((account) => account.accountId === second);
  assert.equal(chosen?.identityStatus, "UNVERIFIED");
  assert.equal(chosen?.connectionStatus, "MANUAL_ONLY");
  assert.equal(chosen?.credentialHealth, "USABLE");
  assert.equal(other?.credentialHealth, "NONE");
  const stored = await pool.query("SELECT access_ciphertext::text FROM credentials WHERE account_id = $1", [first]);
  assert.equal(String(stored.rows[0].access_ciphertext).includes("access-token"), false);
  let unexpectedDispatches = 0;
  const options = { state: started.state, code: "auth-code", actorUserId: owner, sessionId, clientId: "client", clientSecret: "secret", redirectUri: "http://localhost:3000/api/v1/oauth/callback", keyring, fetchImpl: async () => { unexpectedDispatches++; throw new Error("must not dispatch"); } };
  await assert.rejects(() => saveXLogin(pool, options));
  // Manual mode remains usable alongside a saved, unverified login.
  const manualPost = await createManualPost(pool, { actorUserId: owner, scopeId, accountId: first, dedupKey: "after-login" });
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId: first, postId: manualPost.postId, observedAt: "2026-10-07T13:00:00Z", collectedAt: "2026-10-07T13:00:01Z", observationKey: "manual-after-login", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1" }] });
  assert.equal((await listAccountHealth(pool, { actorUserId: owner, scopeId })).filter((row) => row.accountId === first).length, 1);
  await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId: first });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM credentials WHERE account_id = $1 AND revoked_at IS NULL", [first])).rows[0].n, 0);
  const pending = await beginOAuthAttempt(pool, { actorUserId: owner, sessionId, scopeId, provider: "x", intendedAccountId: first, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey });
  let calls = 0;
  await assert.rejects(() => saveXLogin(pool, { ...options, state: pending.state, fetchImpl: async () => {
    calls++;
    await assert.rejects(() => saveXLogin(pool, { ...options, state: pending.state }));
    await disconnectVerifiedAccount(pool, { actorUserId: owner, scopeId, accountId: first });
    return new Response(JSON.stringify({ access_token: "late-token" }));
  } }));
  assert.equal(calls, 1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM credentials WHERE account_id = $1 AND revoked_at IS NULL", [first])).rows[0].n, 0);
  const adminUser = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'removed-x-admin', 'removed@example.com', 'example.com')", [adminUser]);
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')", [scopeId, adminUser]);
  const removed = await beginOAuthAttempt(pool, { actorUserId: adminUser, sessionId, scopeId, provider: "x", intendedAccountId: second, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey });
  await pool.query("UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2", [scopeId, adminUser]);
  await assert.rejects(() => saveXLogin(pool, { ...options, state: removed.state, actorUserId: adminUser }));
  assert.equal(unexpectedDispatches, 0);
  await pool.end();
});
