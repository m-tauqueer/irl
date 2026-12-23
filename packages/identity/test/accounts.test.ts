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
  credentialKeyring,
  decryptString,
  disconnectVerifiedAccount,
  sha256,
  addManualObservation,
  appendSnapshotCorrection,
  createManualPost,
  decideAccountReview,
  renameAccountDisplay,
  addFollowerReading,
  audienceChange,
  correctFollowerReading,
  listAccountReviews,
  withdrawFollowerReading,
  saveXLogin,
  upgradeManualAccount,
  type VerifiedSocialIdentity,
} from "../src/index.js";
import { fixtureIdentityEvidence, readCounts, type IdentityEvidenceAdapter, type IdentityEvidenceCollector, type ProviderPostAuthorship } from "@ca/domain";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_accounts";
const installationId = "00000000-0000-4000-8000-000000000001";
const cutoff = "2026-10-07T00:00:00.000Z";
const encryptionKey = Buffer.alloc(32, 7).toString("base64");
const keyring = credentialKeyring({ activeKeyId: "local-1", activeKey: encryptionKey });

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
  // A verified account is shown as the platform names it.
  await assert.rejects(renameAccountDisplay(pool, { actorUserId: owner, scopeId: personalScope, accountId: claimed.accountId, displayHandle: "@renamed" }), (error: unknown) => error instanceof ContractError && error.code === "CONFLICT" && error.details?.reason === "NAME_FROM_PLATFORM");
  const renamed = await pool.query(
    `SELECT scope_accounts.display_handle, social_profiles.external_account_id
     FROM scope_accounts JOIN social_profiles ON social_profiles.id = scope_accounts.social_profile_id WHERE scope_accounts.id = $1`,
    [claimed.accountId],
  );
  assert.notEqual(renamed.rows[0].display_handle, "renamed");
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

function evidence(externalAccountId: string, posts: ProviderPostAuthorship[] = []): IdentityEvidenceCollector {
  return fixtureIdentityEvidence({ profile: { platform: "x", identityNamespace: "global", externalAccountId, entityType: "profile", displayHandle: `@${externalAccountId}` }, posts });
}

async function manualPost(pool: pg.Pool, actorUserId: string, scopeId: string, accountId: string, dedupKey: string, likes: string[]): Promise<string> {
  const { postId } = await createManualPost(pool, { actorUserId, scopeId, accountId, dedupKey, publishedAt: "2026-10-08T00:00:00.000Z" });
  for (const [index, value] of likes.entries()) {
    await addManualObservation(pool, {
      actorUserId, scopeId, accountId, postId,
      observedAt: `2026-10-${10 + index}T00:00:00.000Z`, collectedAt: `2026-10-${10 + index}T00:05:00.000Z`,
      observationKey: `${dedupKey}-${index}`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value }],
    });
  }
  return postId;
}

const providerTokens: string[] = [];

function via(collector: IdentityEvidenceCollector): IdentityEvidenceAdapter {
  return ({ accessToken }) => {
    providerTokens.push(accessToken);
    return collector;
  };
}

// Save a provider login on the stub through the real OAuth attempt path; the token exchange is a local fake.
async function saveLogin(pool: pg.Pool, actorUserId: string, scopeId: string, accountId: string): Promise<void> {
  const sessionId = randomUUID();
  const start = await beginOAuthAttempt(pool, { actorUserId, sessionId, scopeId, provider: "x", intendedAccountId: accountId, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey });
  await saveXLogin(pool, {
    state: start.state, code: "code", actorUserId, sessionId, clientId: "client", clientSecret: "secret",
    redirectUri: "http://localhost:3000/api/v1/oauth/callback", keyring,
    fetchImpl: async () => new Response(JSON.stringify({ access_token: `access-${accountId}`, refresh_token: `refresh-${accountId}` }), { status: 200 }),
  });
}

async function stubState(pool: pg.Pool, accountId: string) {
  return (await pool.query("SELECT identity_status, connection_status, social_profile_id FROM scope_accounts WHERE id = $1", [accountId])).rows[0];
}

test("stub upgrade verifies provider evidence, keeps manual lineage and reviews same-scope duplicates", async () => {
  const pool = await recreate();
  const owner = await user(pool, "u-owner", "u-owner@example.com");
  const admin = await user(pool, "u-admin", "u-admin@example.com");
  const member = await user(pool, "u-member", "u-member@example.com");
  const rival = await user(pool, "u-rival", "u-rival@example.com");
  const workspace = (await createWorkspace(pool, { ownerUserId: owner, name: "Upgrade" })).scopeId;
  const rivalScope = (await createWorkspace(pool, { ownerUserId: rival, name: "Hidden Rival Name" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE'), ($1, $3, 'MEMBER', 'ACTIVE')", [workspace, admin, member]);
  const stub = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x", displayHandle: "@mine" })).accountId;
  const postA = await manualPost(pool, owner, workspace, stub, "a", ["5", "7"]);
  const postB = await manualPost(pool, owner, workspace, stub, "b", ["1"]);
  const official = evidence("official-1", [
    { externalPostId: "ext-a", authorExternalAccountId: "official-1" },
    { externalPostId: "ext-b", authorExternalAccountId: "someone-else" },
  ]);

  let asked = 0;
  const counting: IdentityEvidenceCollector = { ...official, resolveAuthenticatedProfile: async () => { asked += 1; return official.resolveAuthenticatedProfile(); } };
  // Without a stored provider login there is no evidence source, and the provider is not asked.
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(counting), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED",
  );
  await saveLogin(pool, owner, workspace, stub);
  // A login stored under another key cannot be opened.
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring: credentialKeyring({ activeKeyId: "local-1", activeKey: Buffer.alloc(32, 1).toString("base64") }), adapter: via(counting), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED",
  );
  // Members cannot upgrade, and the provider is not asked before authorization.
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: member, scopeId: workspace, accountId: stub, keyring, adapter: via(counting), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  assert.equal(asked, 0);

  // Invalid declared author and a post the provider did not return are both rejected; the stub is unchanged.
  for (const posts of [[{ postId: postA, externalPostId: "ext-a" }, { postId: postB, externalPostId: "ext-b" }], [{ postId: postB, externalPostId: "ext-unknown" }]]) {
    await assert.rejects(
      () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(official), posts }),
      (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
    );
  }
  assert.deepEqual(await stubState(pool, stub), { identity_status: "UNVERIFIED", connection_status: "MANUAL_ONLY", social_profile_id: null });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_profiles")).rows[0].count, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM posts WHERE account_id = $1 AND external_post_id IS NOT NULL", [stub])).rows[0].count, 0);
  const mismatches = await pool.query("SELECT rejected_posts, collector_id FROM account_identity_evidence WHERE account_id = $1 AND outcome = 'AUTHOR_MISMATCH' ORDER BY created_at, id", [stub]);
  assert.equal(mismatches.rowCount, 2);
  assert.deepEqual(mismatches.rows[0].rejected_posts, [postB]);
  assert.equal(mismatches.rows[0].collector_id, "fixture-identity-evidence");
  // A caller-declared post that belongs to another account is rejected before the provider is asked.
  const rivalStub = (await createManualStub(pool, { actorUserId: rival, scopeId: rivalScope, platform: "x" })).accountId;
  await saveLogin(pool, rival, rivalScope, rivalStub);
  const rivalPost = await manualPost(pool, rival, rivalScope, rivalStub, "r", []);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(counting), posts: [{ postId: rivalPost, externalPostId: "ext-a" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR",
  );
  assert.equal(asked, 0);

  // Competing verified claim: a profile owned by another scope returns a generic conflict.
  const rivalUpgrade = await upgradeManualAccount(pool, { actorUserId: rival, scopeId: rivalScope, accountId: rivalStub, keyring, adapter: via(evidence("taken")), posts: [] });
  assert.equal(rivalUpgrade.outcome, "upgraded");
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(evidence("taken")), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "ACCOUNT_OWNERSHIP_CONFLICT" && !error.message.includes("Hidden") && !error.message.includes(rivalScope),
  );
  assert.deepEqual(await stubState(pool, stub), { identity_status: "UNVERIFIED", connection_status: "MANUAL_ONLY", social_profile_id: null });
  const conflict = await pool.query("SELECT social_profile_id, target_account_id FROM account_identity_evidence WHERE account_id = $1 AND outcome = 'OWNERSHIP_CONFLICT'", [stub]);
  assert.deepEqual(conflict.rows, [{ social_profile_id: null, target_account_id: null }]);
  // Two scopes racing for one unclaimed profile: one wins, the other gets the generic conflict.
  const racerA = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x" })).accountId;
  const racerB = (await createManualStub(pool, { actorUserId: rival, scopeId: rivalScope, platform: "x" })).accountId;
  await saveLogin(pool, owner, workspace, racerA);
  await saveLogin(pool, rival, rivalScope, racerB);
  const raced = await Promise.allSettled([
    upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: racerA, keyring, adapter: via(evidence("contested")), posts: [] }),
    upgradeManualAccount(pool, { actorUserId: rival, scopeId: rivalScope, accountId: racerB, keyring, adapter: via(evidence("contested")), posts: [] }),
  ]);
  assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(raced.filter((result) => result.status === "rejected" && result.reason instanceof ContractError && result.reason.code === "ACCOUNT_OWNERSHIP_CONFLICT").length, 1);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_profiles WHERE external_account_id = 'contested'")).rows[0].count, 1);

  // Rollback: a failure after the profile claim leaves no profile and an unverified stub.
  await pool.query("UPDATE posts SET external_post_id = 'stale' WHERE id = $1", [postA]);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(official), posts: [{ postId: postA, externalPostId: "ext-a" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.deepEqual(await stubState(pool, stub), { identity_status: "UNVERIFIED", connection_status: "MANUAL_ONLY", social_profile_id: null });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_profiles WHERE external_account_id = 'official-1'")).rows[0].count, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM account_identity_evidence WHERE account_id = $1 AND outcome = 'VERIFIED'", [stub])).rows[0].count, 0);
  await pool.query("UPDATE posts SET external_post_id = NULL WHERE id = $1", [postA]);

  // A relink or disconnect while the provider answers invalidates the evidence.
  const relinked: IdentityEvidenceCollector = { ...official, resolveAuthenticatedProfile: async () => {
    await pool.query("UPDATE scope_accounts SET generation = generation + 1 WHERE id = $1", [stub]);
    return official.resolveAuthenticatedProfile();
  } };
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(relinked), posts: [{ postId: postA, externalPostId: "ext-a" }] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.equal((await stubState(pool, stub)).identity_status, "UNVERIFIED");

  // Accepted matching-post import: the stub keeps its ids, manual source and self-reported observations.
  const before = await pool.query("SELECT id, likes::text, source_kind, trust, observed_at FROM post_snapshots WHERE post_id = $1 ORDER BY observed_at", [postA]);
  const upgraded = await upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(official), posts: [{ postId: postA, externalPostId: "ext-a" }] });
  assert.equal(upgraded.outcome, "upgraded");
  assert.equal(upgraded.accountId, stub);
  assert.equal(providerTokens.at(-1), `access-${stub}`);
  const verifiedStub = await stubState(pool, stub);
  assert.equal(verifiedStub.identity_status, "VERIFIED");
  const accepted = await pool.query("SELECT external_post_id, metadata_source, manual_dedup_key FROM posts WHERE id = $1", [postA]);
  assert.deepEqual(accepted.rows[0], { external_post_id: "ext-a", metadata_source: "MANUAL", manual_dedup_key: "a" });
  assert.equal((await pool.query("SELECT external_post_id FROM posts WHERE id = $1", [postB])).rows[0].external_post_id, null);
  const after = await pool.query("SELECT id, likes::text, source_kind, trust, observed_at FROM post_snapshots WHERE post_id = $1 ORDER BY observed_at", [postA]);
  assert.deepEqual(after.rows, before.rows);
  assert.ok(after.rows.every((row) => row.source_kind === "MANUAL" && row.trust === "SELF_REPORTED"));
  const proof = await pool.query("SELECT social_profile_id, verified_posts FROM account_identity_evidence WHERE id = $1", [upgraded.evidenceId]);
  assert.equal(proof.rows[0].social_profile_id, verifiedStub.social_profile_id);
  assert.deepEqual(proof.rows[0].verified_posts, [{ postId: postA, externalPostId: "ext-a" }]);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, keyring, adapter: via(official), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );

  // Same-scope duplicate: a second stub for the same profile opens a review instead of merging.
  const duplicate = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x", displayHandle: "@mine-again" })).accountId;
  await saveLogin(pool, owner, workspace, duplicate);
  const postC = await manualPost(pool, owner, workspace, duplicate, "c", ["9"]);
  const original = await pool.query("SELECT id, binding_id, observed_at FROM post_snapshots WHERE post_id = $1", [postC]);
  const firstCorrection = await appendSnapshotCorrection(pool, {
    actorUserId: owner, scopeId: workspace, accountId: duplicate, bindingId: original.rows[0].binding_id, postId: postC,
    supersedesSnapshotId: original.rows[0].id, observedAt: original.rows[0].observed_at, collectedAt: new Date("2026-10-10T01:00:00.000Z"),
    observationKey: "c-correction", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "11" }],
  });
  // A correction of the correction, recorded with an earlier collection time, must still copy after its predecessor.
  await appendSnapshotCorrection(pool, {
    actorUserId: owner, scopeId: workspace, accountId: duplicate, bindingId: original.rows[0].binding_id, postId: postC,
    supersedesSnapshotId: firstCorrection.snapshotId, observedAt: original.rows[0].observed_at, collectedAt: new Date("2026-10-10T00:30:00.000Z"),
    observationKey: "c-correction-2", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "12" }],
  });
  const duplicateEvidence = evidence("official-1", [{ externalPostId: "ext-c", authorExternalAccountId: "official-1" }]);
  const review = await upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, keyring, adapter: via(duplicateEvidence), posts: [{ postId: postC, externalPostId: "ext-c" }] });
  assert.equal(review.outcome, "review_required");
  if (review.outcome !== "review_required") throw new Error("expected review");
  const repeat = await upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, keyring, adapter: via(duplicateEvidence), posts: [{ postId: postC, externalPostId: "ext-c" }] });
  assert.deepEqual(repeat, review);
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, keyring, adapter: via(duplicateEvidence), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.deepEqual(await stubState(pool, duplicate), { identity_status: "UNVERIFIED", connection_status: "MANUAL_ONLY", social_profile_id: null });
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM posts WHERE account_id = $1", [stub])).rows[0].count, 2);
  await assert.rejects(
    () => decideAccountReview(pool, { actorUserId: member, scopeId: workspace, reviewId: review.reviewId, decision: "approve" }),
    (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE",
  );
  await assert.rejects(
    () => decideAccountReview(pool, { actorUserId: rival, scopeId: rivalScope, reviewId: review.reviewId, decision: "approve" }),
    (error: unknown) => error instanceof ContractError && error.code === "NOT_FOUND",
  );
  // Follower counts typed on the spare account describe the same profile, so they move over with the posts.
  const follow = (accountId: string, day: number, value: string) => addFollowerReading(pool, { actorUserId: owner, scopeId: workspace, accountId, observedAt: `2026-10-${day}T00:00:00.000Z`, observationKey: `f-${day}`, metrics: readCounts({ followers: value }, ["followers"]) });
  const typo = await follow(duplicate, 10, "1000");
  await correctFollowerReading(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, snapshotId: typo.snapshotId, observationKey: "fix", metrics: readCounts({ followers: "100" }, ["followers"]) });
  const slip = await follow(duplicate, 11, "999");
  await withdrawFollowerReading(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, snapshotId: slip.snapshotId });
  await follow(duplicate, 12, "120");
  await follow(stub, 12, "121");
  assert.deepEqual((await listAccountReviews(pool, { actorUserId: owner, scopeId: workspace })).map((item) => [item.reviewId, item.followerReadings]), [[review.reviewId, 2]]);
  const approved = await decideAccountReview(pool, { actorUserId: admin, scopeId: workspace, reviewId: review.reviewId, decision: "approve" });
  // The connected account already has a reading for the 12th; its own stays and the other is counted as left behind.
  assert.deepEqual(approved, { status: "APPROVED", importedPosts: 1, importedSnapshots: 3, snapshotsLeft: 0, importedFollowers: 1, followersLeft: 1 });
  const audience = await audienceChange(pool, { actorUserId: owner, scopeId: workspace, accountId: stub, from: new Date("2026-10-09T00:00:00Z"), to: new Date("2026-10-20T00:00:00Z"), knowledgeCutoffAt: new Date() });
  assert.deepEqual(audience.observations.items.map((item) => [item.value, item.source.trust]), [["100", "SELF_REPORTED"], ["121", "SELF_REPORTED"]]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM account_snapshots WHERE account_id = $1", [duplicate])).rows[0].n, 5);
  const imported = await pool.query(
    "SELECT id, external_post_id, metadata_source, manual_dedup_key, content_metadata -> 'importedFrom' AS lineage FROM posts WHERE account_id = $1 AND external_post_id = 'ext-c'",
    [stub],
  );
  assert.equal(imported.rows[0].metadata_source, "MANUAL");
  assert.equal(imported.rows[0].manual_dedup_key, "c");
  assert.deepEqual(imported.rows[0].lineage, { accountId: duplicate, postId: postC, reviewId: review.reviewId });
  // Each copy keeps its value, provenance and observation time, and its correction chain stays inside the copied post.
  const copies = await pool.query(
    `SELECT copy.likes::text AS likes, copy.source_kind, copy.trust, copy.observed_at, previous.likes::text AS supersedes_likes, previous.post_id AS supersedes_post
     FROM post_snapshots copy LEFT JOIN post_snapshots previous ON previous.id = copy.supersedes_snapshot_id
     WHERE copy.post_id = $1 ORDER BY copy.likes::int`,
    [imported.rows[0].id],
  );
  assert.deepEqual(copies.rows.map((row) => [row.likes, row.supersedes_likes, row.source_kind, row.trust]), [
    ["9", null, "MANUAL", "SELF_REPORTED"], ["11", "9", "MANUAL", "SELF_REPORTED"], ["12", "11", "MANUAL", "SELF_REPORTED"],
  ]);
  assert.ok(copies.rows.every((row) => row.observed_at.getTime() === original.rows[0].observed_at.getTime()));
  assert.ok(copies.rows.every((row) => row.supersedes_post === null || row.supersedes_post === imported.rows[0].id));
  const lineage = await pool.query("SELECT deletion_state, (SELECT count(*)::int FROM post_snapshots WHERE post_id = posts.id) AS snapshots FROM posts WHERE id = $1", [postC]);
  assert.deepEqual(lineage.rows[0], { deletion_state: "MERGED", snapshots: 3 });
  assert.deepEqual(await stubState(pool, duplicate), { identity_status: "UNVERIFIED", connection_status: "MANUAL_ONLY", social_profile_id: null });
  await assert.rejects(
    () => decideAccountReview(pool, { actorUserId: owner, scopeId: workspace, reviewId: review.reviewId, decision: "approve" }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  // The stub's provider login is retired once the profile is known to belong to the other account.
  const retired = async (accountId: string) => (await pool.query(
    `SELECT (SELECT count(*)::int FROM collector_bindings WHERE account_id = $1 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL) AS bindings,
            (SELECT count(*)::int FROM credentials WHERE account_id = $1 AND revoked_at IS NULL) AS credentials`,
    [accountId],
  )).rows[0];
  assert.deepEqual(await retired(duplicate), { bindings: 0, credentials: 0 });
  await assert.rejects(
    () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: duplicate, keyring, adapter: via(duplicateEvidence), posts: [] }),
    (error: unknown) => error instanceof ContractError && error.code === "REAUTH_REQUIRED",
  );

  // The owning account already tracks the same manual key without a provider id: approval merges into that post
  // instead of creating a second active post for the same content.
  const tracked = await manualPost(pool, owner, workspace, stub, "shared", ["3"]);
  const fourth = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x" })).accountId;
  await saveLogin(pool, owner, workspace, fourth);
  const postS = await manualPost(pool, owner, workspace, fourth, "shared", ["4"]);
  const sharedReview = await upgradeManualAccount(pool, {
    actorUserId: owner, scopeId: workspace, accountId: fourth,
    keyring, adapter: via(evidence("official-1", [{ externalPostId: "ext-s", authorExternalAccountId: "official-1" }])), posts: [{ postId: postS, externalPostId: "ext-s" }],
  });
  if (sharedReview.outcome !== "review_required") throw new Error("expected review");
  assert.deepEqual(await decideAccountReview(pool, { actorUserId: owner, scopeId: workspace, reviewId: sharedReview.reviewId, decision: "approve" }), { status: "APPROVED", importedPosts: 1, importedSnapshots: 0, snapshotsLeft: 1, importedFollowers: 0, followersLeft: 0 });
  const merged = await pool.query(
    `SELECT id, external_post_id, content_metadata -> 'importedFrom' ->> 'postId' AS source, (SELECT count(*)::int FROM post_snapshots WHERE post_id = posts.id) AS snapshots
     FROM posts WHERE account_id = $1 AND manual_dedup_key = 'shared' AND deletion_state = 'ACTIVE'`,
    [stub],
  );
  assert.deepEqual(merged.rows, [{ id: tracked, external_post_id: "ext-s", source: postS, snapshots: 1 }]);
  // One self-reported reading per moment (decision 0025): the original keeps the one left out.
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots WHERE post_id = $1", [postS])).rows[0].count, 1);
  const activeShared = await pool.query("SELECT count(*)::int AS count FROM posts WHERE scope_id = $1 AND manual_dedup_key = 'shared' AND deletion_state = 'ACTIVE'", [workspace]);
  assert.equal(activeShared.rows[0].count, 1);
  // The same manual key already bound to a different provider id needs a person: approval is a conflict and changes nothing.
  const fifth = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x" })).accountId;
  await saveLogin(pool, owner, workspace, fifth);
  const postZ = await manualPost(pool, owner, workspace, fifth, "a", ["1"]);
  const clash = await upgradeManualAccount(pool, {
    actorUserId: owner, scopeId: workspace, accountId: fifth,
    keyring, adapter: via(evidence("official-1", [{ externalPostId: "ext-z", authorExternalAccountId: "official-1" }])), posts: [{ postId: postZ, externalPostId: "ext-z" }],
  });
  if (clash.outcome !== "review_required") throw new Error("expected review");
  await assert.rejects(
    () => decideAccountReview(pool, { actorUserId: owner, scopeId: workspace, reviewId: clash.reviewId, decision: "approve" }),
    (error: unknown) => error instanceof ContractError && error.code === "CONFLICT",
  );
  assert.equal((await pool.query("SELECT review_status FROM account_identity_evidence WHERE id = $1", [clash.reviewId])).rows[0].review_status, "PENDING");
  assert.equal((await pool.query("SELECT deletion_state FROM posts WHERE id = $1", [postZ])).rows[0].deletion_state, "ACTIVE");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM posts WHERE external_post_id = 'ext-z'")).rows[0].count, 0);
  assert.deepEqual(await retired(fifth), { bindings: 1, credentials: 1 });

  // A rejected review imports nothing and leaves the stub usable.
  const third = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x" })).accountId;
  await saveLogin(pool, owner, workspace, third);
  const postD = await manualPost(pool, owner, workspace, third, "d", ["2"]);
  const declined = await upgradeManualAccount(pool, {
    actorUserId: owner, scopeId: workspace, accountId: third,
    keyring, adapter: via(evidence("official-1", [{ externalPostId: "ext-d", authorExternalAccountId: "official-1" }])), posts: [{ postId: postD, externalPostId: "ext-d" }],
  });
  if (declined.outcome !== "review_required") throw new Error("expected review");
  assert.deepEqual(await decideAccountReview(pool, { actorUserId: owner, scopeId: workspace, reviewId: declined.reviewId, decision: "reject" }), { status: "REJECTED", importedPosts: 0, importedSnapshots: 0, snapshotsLeft: 0, importedFollowers: 0, followersLeft: 0 });
  assert.equal((await pool.query("SELECT deletion_state FROM posts WHERE id = $1", [postD])).rows[0].deletion_state, "ACTIVE");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM posts WHERE external_post_id = 'ext-d'")).rows[0].count, 0);
  assert.deepEqual(await retired(third), { bindings: 0, credentials: 0 });

  // Production refuses fixture evidence by identity; renaming the fixture does not get past the check.
  const sixth = (await createManualStub(pool, { actorUserId: owner, scopeId: workspace, platform: "x" })).accountId;
  await saveLogin(pool, owner, workspace, sixth);
  const disguised = evidence("someone-new");
  (disguised as { collectorId: string }).collectorId = "x-live-v1";
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await assert.rejects(
      () => upgradeManualAccount(pool, { actorUserId: owner, scopeId: workspace, accountId: sixth, keyring, adapter: via(disguised), posts: [] }),
      (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE",
    );
  } finally {
    if (environment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = environment;
  }
  assert.equal((await stubState(pool, sixth)).identity_status, "UNVERIFIED");
  const audits = await pool.query("SELECT action FROM audit_events WHERE scope_id = $1 AND action LIKE 'account.%' ORDER BY created_at", [workspace]);
  const actions = audits.rows.map((row) => row.action);
  for (const action of ["account.identity_evidence.author_mismatch", "account.identity_evidence.ownership_conflict", "account.upgrade", "account.identity_evidence.review_required", "account.review_import", "account.review_reject"]) {
    assert.ok(actions.includes(action), action);
  }
  await pool.end();
});
