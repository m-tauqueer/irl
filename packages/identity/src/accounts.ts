import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { cleanHandle, isFixtureEvidence, verifyDeclaredAuthorship, type IdentityEvidenceAdapter, type IdentityEvidenceCollector } from "@ca/domain";
import { authorize } from "./access.js";
import { assertOutboundAllowed } from "./outbound.js";
import { encryptString, randomToken, sha256, type CredentialKeyring } from "./crypto.js";
import { openStoredSecret } from "./credentials.js";
import { meteredIdentityCall } from "./identity-call.js";
import { inEffect } from "./in-effect.js";
import { copyFollowerReadings, manualBinding } from "./readings.js";
import { assertStatedNumbers, knownPosts, xNumberOf } from "./reported-posts.js";

const INSTALLATION_ID = "00000000-0000-4000-8000-000000000001";
const OAUTH_TTL_MS = 10 * 60 * 1000;
const PLATFORMS = new Set(["x", "linkedin", "instagram", "reddit"]);
/** Reddit has no route here, so it is not offered for new accounts. Ones already stored keep working. */
const NEW_PLATFORMS = new Set(["x", "linkedin", "instagram"]);
const ENTITY_TYPES = new Set(["profile", "page", "company"]);
const RETURN_PATH = /^\/(personal|scopes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/accounts)?)$/;

export interface VerifiedSocialIdentity {
  platform: string;
  identityNamespace: string;
  externalAccountId: string;
  entityType: string;
  displayHandle?: string | null;
  displayName?: string | null;
}

export interface OAuthStart {
  state: string;
  nonce: string;
  codeChallenge: string;
  expiresAt: Date;
  returnPath: string;
}

interface AccountRow {
  id: string;
  scope_id: string;
  social_profile_id: string | null;
  identity_status: "UNVERIFIED" | "VERIFIED";
  connection_status: string;
  platform: string;
  profile_platform: string | null;
  identity_namespace: string | null;
  external_account_id: string | null;
  entity_type: string | null;
}

function controlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function token(value: string, label: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || controlCharacter(trimmed)) throw new ContractError("VALIDATION_ERROR");
  if (label === "platform" && !PLATFORMS.has(trimmed)) throw new ContractError("VALIDATION_ERROR");
  if (label === "entity" && !ENTITY_TYPES.has(trimmed)) throw new ContractError("VALIDATION_ERROR");
  if (label === "namespace" && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) throw new ContractError("VALIDATION_ERROR");
  return trimmed;
}

function optionalLabel(value: string | null | undefined, max: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new ContractError("VALIDATION_ERROR");
  return trimmed;
}

export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !RETURN_PATH.test(value)) throw new ContractError("VALIDATION_ERROR");
  return value;
}

function identityOf(input: VerifiedSocialIdentity): VerifiedSocialIdentity {
  return {
    platform: token(input.platform, "platform", 32),
    identityNamespace: token(input.identityNamespace, "namespace", 64),
    externalAccountId: token(input.externalAccountId, "external", 200),
    entityType: token(input.entityType, "entity", 32),
    displayHandle: optionalLabel(input.displayHandle, 80),
    displayName: optionalLabel(input.displayName, 120),
  };
}

function postUuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new ContractError("VALIDATION_ERROR");
  return value.toLowerCase();
}

function profileKey(identity: VerifiedSocialIdentity): string {
  return JSON.stringify(["social", identity.platform, identity.identityNamespace, identity.externalAccountId, identity.entityType]);
}

async function cutoff(client: pg.PoolClient): Promise<Date> {
  const result = await client.query<{ deployment_cutoff_at: Date }>(
    "SELECT deployment_cutoff_at FROM installation_config WHERE id = $1",
    [INSTALLATION_ID],
  );
  const value = result.rows[0]?.deployment_cutoff_at;
  if (!value) throw new ContractError("SERVICE_UNAVAILABLE");
  return value;
}

async function audit(client: pg.PoolClient, scopeId: string, actorUserId: string, action: string, targetIds: string[]): Promise<void> {
  await insertAuditEvent(client, { scopeId, actorUserId, action, targetIds, operationId: randomUUID() });
}

async function lockAccount(client: pg.PoolClient, scopeId: string, accountId: string): Promise<AccountRow> {
  const result = await client.query<AccountRow>(
    `SELECT scope_accounts.id, scope_accounts.scope_id, scope_accounts.social_profile_id, scope_accounts.identity_status,
            scope_accounts.connection_status, scope_accounts.platform, social_profiles.platform AS profile_platform,
            social_profiles.identity_namespace, social_profiles.external_account_id, social_profiles.entity_type
     FROM scope_accounts
     LEFT JOIN social_profiles ON social_profiles.id = scope_accounts.social_profile_id
     WHERE scope_accounts.id = $1 AND scope_accounts.scope_id = $2
     FOR UPDATE OF scope_accounts`,
    [accountId, scopeId],
  );
  const account = result.rows[0];
  if (!account) throw new ContractError("NOT_FOUND");
  return account;
}

/** An account of this scope with the same handle, however it was typed. Other scopes are never looked at. */
async function sameHandle(client: pg.PoolClient, scopeId: string, platform: string, handle: string, except: string | null = null): Promise<string | null> {
  const rows = await client.query<{ id: string; display_handle: string }>("SELECT id, display_handle FROM scope_accounts WHERE scope_id = $1 AND platform = $2 AND display_handle IS NOT NULL ORDER BY created_at, id", [scopeId, platform]);
  const plain = (value: string) => { try { return cleanHandle(platform, value).toLowerCase(); } catch { return value.toLowerCase(); } };
  return rows.rows.find((row) => row.id !== except && plain(row.display_handle) === plain(handle))?.id ?? null;
}

export async function createManualStub(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; platform: string; displayHandle?: string | null; displayName?: string | null; /** False refuses once when an account here already has the handle, so the person can decide. */ allowDuplicate?: boolean },
): Promise<{ accountId: string }> {
  const platform = token(input.platform, "platform", 32);
  if (!NEW_PLATFORMS.has(platform)) throw new ContractError("VALIDATION_ERROR", { reason: "PLATFORM_NOT_OFFERED" });
  const displayHandle = optionalLabel(input.displayHandle ? cleanHandle(platform, input.displayHandle) : null, 80);
  const displayName = optionalLabel(input.displayName, 120);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    if (input.allowDuplicate === false && displayHandle) {
      const twin = await sameHandle(client, input.scopeId, platform, displayHandle);
      if (twin) throw new ContractError("CONFLICT", { reason: "LIKELY_DUPLICATE", accountId: twin, handle: displayHandle });
    }
    const accountId = randomUUID();
    await client.query(
      `INSERT INTO scope_accounts (id, scope_id, platform, display_handle, display_name, identity_status, connection_status, eligible_posts_since)
       VALUES ($1, $2, $3, $4, $5, 'UNVERIFIED', 'MANUAL_ONLY', $6)`,
      [accountId, input.scopeId, platform, displayHandle, displayName, await cutoff(client)],
    );
    await audit(client, input.scopeId, input.actorUserId, "account.manual_create", [accountId]);
    return { accountId };
  });
}

/** Changes how an account typed in by hand is shown. A verified one keeps the name the platform gave it. What is left out stays. The name proves nothing and changes no ownership. */
export async function renameAccountDisplay(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; displayHandle?: string | null; displayName?: string | null; /** False refuses once when another account here has the handle. */ allowDuplicate?: boolean },
): Promise<void> {
  const displayName = optionalLabel(input.displayName, 120);
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await lockAccount(client, input.scopeId, input.accountId);
    if (account.identity_status !== "UNVERIFIED") throw new ContractError("CONFLICT", { reason: "NAME_FROM_PLATFORM" });
    const displayHandle = optionalLabel(input.displayHandle ? cleanHandle(account.platform, input.displayHandle) : null, 80);
    if (input.allowDuplicate === false && displayHandle) {
      const twin = await sameHandle(client, input.scopeId, account.platform, displayHandle, account.id);
      if (twin) throw new ContractError("CONFLICT", { reason: "LIKELY_DUPLICATE", accountId: twin, handle: displayHandle });
    }
    await client.query(
      "UPDATE scope_accounts SET display_handle = CASE WHEN $3 THEN $4 ELSE display_handle END, display_name = CASE WHEN $5 THEN $6 ELSE display_name END WHERE id = $1 AND scope_id = $2",
      [account.id, input.scopeId, input.displayHandle !== undefined, displayHandle, input.displayName !== undefined, displayName],
    );
    await audit(client, input.scopeId, input.actorUserId, "account.rename", [account.id]);
  });
}

export async function disconnectVerifiedAccount(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string },
): Promise<void> {
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await lockAccount(client, input.scopeId, input.accountId);
    await client.query(
      `UPDATE scope_accounts SET connection_status = CASE WHEN identity_status = 'VERIFIED' THEN 'DISCONNECTED'::connection_status ELSE 'MANUAL_ONLY'::connection_status END, generation = generation + 1
       WHERE id = $1 AND scope_id = $2`,
      [account.id, input.scopeId],
    );
    await client.query("UPDATE oauth_attempts SET consumed_at = clock_timestamp() WHERE intended_account_id = $1 AND scope_id = $2 AND consumed_at IS NULL", [account.id, input.scopeId]);
    await client.query(
      `UPDATE collector_bindings SET status = 'SUPERSEDED', superseded_at = clock_timestamp()
       WHERE account_id = $1 AND scope_id = $2 AND superseded_at IS NULL`,
      [account.id, input.scopeId],
    );
    await client.query(
      `UPDATE credentials SET revoked_at = clock_timestamp(), refresh_lease_owner = NULL, refresh_lease_until = NULL
       WHERE account_id = $1 AND scope_id = $2 AND revoked_at IS NULL`,
      [account.id, input.scopeId],
    );
    await audit(client, input.scopeId, input.actorUserId, "account.disconnect", [account.id]);
  });
}

async function bindVerifiedIdentity(
  client: pg.PoolClient,
  input: { actorUserId: string; scopeId: string; identity: VerifiedSocialIdentity; intendedAccountId?: string },
): Promise<{ accountId: string; outcome: "created" | "upgraded" | "reconnected" }> {
  await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
  const identity = identityOf(input.identity);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [profileKey(identity)]);
  const intended = input.intendedAccountId ? await lockAccount(client, input.scopeId, input.intendedAccountId) : undefined;
  if (intended && intended.platform !== identity.platform) throw new ContractError("ACCOUNT_OWNERSHIP_CONFLICT");
  const existing = await client.query<{ id: string; account_id: string | null; scope_id: string | null }>(
    `SELECT social_profiles.id, scope_accounts.id AS account_id, scope_accounts.scope_id
     FROM social_profiles
     LEFT JOIN scope_accounts ON scope_accounts.social_profile_id = social_profiles.id
     WHERE social_profiles.platform = $1 AND social_profiles.identity_namespace = $2
       AND social_profiles.external_account_id = $3 AND social_profiles.entity_type = $4
     FOR UPDATE OF social_profiles`,
    [identity.platform, identity.identityNamespace, identity.externalAccountId, identity.entityType],
  );
  const profile = existing.rows[0];
  if (profile?.account_id) {
    if (profile.scope_id !== input.scopeId) throw new ContractError("ACCOUNT_OWNERSHIP_CONFLICT");
    if (!intended || intended.id !== profile.account_id) throw new ContractError("CONFLICT");
    await client.query(
      `UPDATE scope_accounts SET connection_status = 'ACTIVE',
         generation = CASE WHEN connection_status = 'ACTIVE' THEN generation ELSE generation + 1 END,
         display_handle = COALESCE($3, display_handle), display_name = COALESCE($4, display_name)
       WHERE id = $1 AND scope_id = $2`,
      [intended.id, input.scopeId, identity.displayHandle, identity.displayName],
    );
    return { accountId: intended.id, outcome: "reconnected" };
  }
  if (intended?.identity_status === "VERIFIED") throw new ContractError("ACCOUNT_OWNERSHIP_CONFLICT");
  const profileId = profile?.id ?? randomUUID();
  if (!profile) {
    await client.query(
      `INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
      [profileId, identity.platform, identity.identityNamespace, identity.externalAccountId, identity.entityType],
    );
  }
  if (intended) {
    const updated = await client.query(
      `UPDATE scope_accounts SET social_profile_id = $3, identity_status = 'VERIFIED', connection_status = 'ACTIVE',
         display_handle = COALESCE($4, display_handle), display_name = COALESCE($5, display_name)
       WHERE id = $1 AND scope_id = $2 AND identity_status = 'UNVERIFIED'`,
      [intended.id, input.scopeId, profileId, identity.displayHandle, identity.displayName],
    );
    if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
    return { accountId: intended.id, outcome: "upgraded" };
  }
  const accountId = randomUUID();
  await client.query(
    `INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, display_name, identity_status, connection_status, eligible_posts_since)
     VALUES ($1, $2, $3, $4, $5, $6, 'VERIFIED', 'ACTIVE', $7)`,
    [accountId, input.scopeId, profileId, identity.platform, identity.displayHandle, identity.displayName, await cutoff(client)],
  );
  return { accountId, outcome: "created" };
}

export async function beginOAuthAttempt(
  pool: pg.Pool,
  input: { actorUserId: string; sessionId: string; scopeId: string; provider: string; intendedAccountId?: string; returnPath: unknown; encryptionKey: string },
): Promise<OAuthStart> {
  const provider = token(input.provider, "platform", 32);
  const returnPath = safeReturnPath(input.returnPath);
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const expiresAt = new Date(Date.now() + OAUTH_TTL_MS);
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    await assertOutboundAllowed(client);
    if (input.intendedAccountId) await lockAccount(client, input.scopeId, input.intendedAccountId);
    await client.query(
      `INSERT INTO oauth_attempts (id, state_hash, actor_user_id, session_id, scope_id, provider, intended_account_id, pkce_verifier_ciphertext, nonce_hash, return_path, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [randomUUID(), sha256(state), input.actorUserId, input.sessionId, input.scopeId, provider, input.intendedAccountId ?? null, encryptString(input.encryptionKey, verifier), sha256(nonce), returnPath, expiresAt],
    );
    await audit(client, input.scopeId, input.actorUserId, "oauth.begin", [input.scopeId]);
  });
  return { state, nonce, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), expiresAt, returnPath };
}

export async function completeOAuthAttempt(
  pool: pg.Pool,
  input: { state: string; nonce: string; actorUserId: string; sessionId: string; identity: VerifiedSocialIdentity; now?: Date },
): Promise<{ accountId: string; scopeId: string; returnPath: string; outcome: "created" | "upgraded" | "reconnected" }> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    const attempt = await client.query<{
      id: string; actor_user_id: string; session_id: string; scope_id: string; provider: string;
      intended_account_id: string | null; nonce_hash: string; return_path: string; expires_at: Date;
    }>(
      `SELECT id, actor_user_id, session_id, scope_id, provider, intended_account_id, nonce_hash, return_path, expires_at
       FROM oauth_attempts WHERE state_hash = $1 FOR UPDATE`,
      [sha256(input.state)],
    );
    const row = attempt.rows[0];
    if (!row || row.nonce_hash !== sha256(input.nonce) || row.expires_at.getTime() <= now.getTime()) throw new ContractError("CONFLICT");
    if (row.actor_user_id !== input.actorUserId || row.session_id !== input.sessionId) throw new ContractError("FORBIDDEN_SCOPE");
    const consumed = await client.query(
      "UPDATE oauth_attempts SET consumed_at = clock_timestamp() WHERE id = $1 AND consumed_at IS NULL",
      [row.id],
    );
    if (consumed.rowCount !== 1) throw new ContractError("CONFLICT");
    const identity = identityOf(input.identity);
    if (identity.platform !== row.provider) throw new ContractError("CONFLICT");
    const bound = await bindVerifiedIdentity(client, {
      actorUserId: input.actorUserId,
      scopeId: row.scope_id,
      identity,
      ...(row.intended_account_id ? { intendedAccountId: row.intended_account_id } : {}),
    });
    await audit(client, row.scope_id, input.actorUserId, "oauth.complete", [bound.accountId]);
    return { accountId: bound.accountId, scopeId: row.scope_id, returnPath: row.return_path, outcome: bound.outcome };
  });
}

interface DeclaredPost {
  postId: string;
  externalPostId: string;
}

interface EvidenceRecord {
  scopeId: string;
  accountId: string;
  actorUserId: string;
  collector: IdentityEvidenceCollector;
  outcome: "VERIFIED" | "AUTHOR_MISMATCH" | "OWNERSHIP_CONFLICT" | "REVIEW_REQUIRED";
  socialProfileId?: string | null;
  targetAccountId?: string | null;
  verified?: DeclaredPost[];
  rejected?: string[];
}

async function recordEvidence(client: pg.PoolClient, input: EvidenceRecord): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO account_identity_evidence (id, scope_id, account_id, target_account_id, social_profile_id, collector_id, adapter_version, outcome, review_status, verified_posts, rejected_posts, requested_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)`,
    [
      id, input.scopeId, input.accountId, input.targetAccountId ?? null, input.socialProfileId ?? null,
      input.collector.collectorId, input.collector.adapterVersion, input.outcome,
      input.outcome === "REVIEW_REQUIRED" ? "PENDING" : null,
      JSON.stringify(input.verified ?? []), JSON.stringify(input.rejected ?? []), input.actorUserId,
    ],
  );
  await audit(client, input.scopeId, input.actorUserId, `account.identity_evidence.${input.outcome.toLowerCase()}`, [input.accountId, id]);
  return id;
}

// Rejections are recorded in their own transaction so the evidence survives the rollback of the upgrade.
async function recordRejection(pool: pg.Pool, input: EvidenceRecord): Promise<void> {
  try {
    await withTransaction(pool, async (client) => {
      await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
      await lockAccount(client, input.scopeId, input.accountId);
      await recordEvidence(client, input);
    });
  } catch {
    // Recording is best effort; the caller's original error is the one returned.
  }
}

async function assertStubPosts(client: pg.PoolClient, scopeId: string, accountId: string, posts: DeclaredPost[]): Promise<void> {
  if (posts.length === 0) return;
  const owned = await client.query(
    "SELECT id FROM posts WHERE scope_id = $1 AND account_id = $2 AND id = ANY($3::uuid[]) AND deletion_state = 'ACTIVE'",
    [scopeId, accountId, posts.map((post) => post.postId)],
  );
  if (owned.rowCount !== posts.length) throw new ContractError("VALIDATION_ERROR");
  await assertStatedNumbers(client, { scopeId, accountId, posts });
}

interface StubLogin {
  account: AccountRow;
  generation: number;
  credentialId: string;
  accessCiphertext: Buffer;
  credentialVersion: number;
  keyId: string;
  envelopeVersion: number;
  bindingId: string;
  expiresAt: Date | null;
}

// The stub must hold a live provider login saved by an authorized OAuth attempt for this account.
async function lockStub(client: pg.PoolClient, input: { actorUserId: string; scopeId: string; accountId: string }, posts: DeclaredPost[]): Promise<StubLogin> {
  await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
  const account = await lockAccount(client, input.scopeId, input.accountId);
  if (account.identity_status !== "UNVERIFIED") throw new ContractError("CONFLICT");
  await assertStubPosts(client, input.scopeId, account.id, posts);
  return savedLogin(client, input.scopeId, account);
}

/** A verified account whose connection ended, holding a login that was saved since. */
async function lockReturning(client: pg.PoolClient, input: { actorUserId: string; scopeId: string; accountId: string }): Promise<StubLogin> {
  await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
  const account = await lockAccount(client, input.scopeId, input.accountId);
  if (account.identity_status !== "VERIFIED" || (account.connection_status !== "DISCONNECTED" && account.connection_status !== "REAUTH_REQUIRED")) throw new ContractError("CONFLICT");
  return savedLogin(client, input.scopeId, account);
}

async function savedLogin(client: pg.PoolClient, scopeId: string, account: AccountRow): Promise<StubLogin> {
  const login = await client.query<{
    generation: number; credential_id: string; access_ciphertext: Buffer; credential_version: number; encryption_key_version: string; envelope_version: number; binding_id: string; expires_at: Date | null;
  }>(
    `SELECT scope_accounts.generation, credentials.id AS credential_id, credentials.access_ciphertext, credentials.credential_version, collector_bindings.id AS binding_id, credentials.expires_at,
            credentials.encryption_key_version, credentials.envelope_version
     FROM scope_accounts
     JOIN collector_bindings ON collector_bindings.account_id = scope_accounts.id AND collector_bindings.scope_id = scope_accounts.scope_id
       AND collector_bindings.source_kind = 'OFFICIAL_API' AND collector_bindings.superseded_at IS NULL
     JOIN credentials ON credentials.binding_id = collector_bindings.id AND credentials.account_id = scope_accounts.id
       AND credentials.scope_id = scope_accounts.scope_id AND credentials.revoked_at IS NULL
     WHERE scope_accounts.id = $1 AND scope_accounts.scope_id = $2
     ORDER BY collector_bindings.created_at DESC, credentials.id LIMIT 1`,
    [account.id, scopeId],
  );
  const row = login.rows[0];
  if (!row) throw new ContractError("REAUTH_REQUIRED");
  return {
    account, generation: row.generation, credentialId: row.credential_id, accessCiphertext: row.access_ciphertext,
    credentialVersion: row.credential_version, keyId: row.encryption_key_version, envelopeVersion: row.envelope_version,
    bindingId: row.binding_id, expiresAt: row.expires_at,
  };
}

interface AskedPlatform {
  collector: IdentityEvidenceCollector;
  identity: VerifiedSocialIdentity;
  authors: Awaited<ReturnType<IdentityEvidenceCollector["lookupPostAuthors"]>>;
}

/** Opens the saved login and asks the platform. A collector that reaches a provider is counted call by call. */
async function askPlatform(pool: pg.Pool, input: { actorUserId: string; scopeId: string; keyring: CredentialKeyring; adapter: IdentityEvidenceAdapter }, login: StubLogin, externalPostIds: string[]): Promise<AskedPlatform> {
  const accessToken = openStoredSecret(input.keyring, {
    scopeId: input.scopeId, accountId: login.account.id, credentialId: login.credentialId, provider: login.account.platform,
    credentialVersion: login.credentialVersion, field: "access",
  }, login.accessCiphertext, { envelopeVersion: login.envelopeVersion, keyId: login.keyId });
  try {
    const collector = input.adapter({ accessToken });
    const metering = collector.metering;
    if (process.env.NODE_ENV === "production" && (isFixtureEvidence(collector) || !metering)) throw new ContractError("CAPABILITY_UNAVAILABLE");
    let ask = <T>(_units: bigint, call: (signal?: AbortSignal) => Promise<T>): Promise<T> => call();
    if (metering) {
      // A login that has ended, or whose end is unknown, is refused here instead of paying for the refusal.
      if (!login.expiresAt || login.expiresAt.getTime() - Date.now() < 60_000) throw new ContractError("REAUTH_REQUIRED");
      const target = { actorUserId: input.actorUserId, scopeId: input.scopeId, accountId: login.account.id, generation: login.generation, provider: login.account.platform, metering, operationId: randomUUID() };
      let attempt = 0;
      ask = (units, call) => meteredIdentityCall(pool, target, attempt += 1, units, call);
    }
    const identity = identityOf(await ask(metering?.profileUnits ?? 0n, (signal) => collector.resolveAuthenticatedProfile(signal)));
    const authors = externalPostIds.length > 0 ? await ask(metering?.postUnits ?? 0n, (signal) => collector.lookupPostAuthors(externalPostIds, signal)) : [];
    if (identity.platform !== login.account.platform) throw new ContractError("CONFLICT");
    return { collector, identity, authors };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError("SERVICE_UNAVAILABLE");
  }
}

function sameLogin(left: StubLogin, right: StubLogin): boolean {
  return left.generation === right.generation && left.credentialId === right.credentialId && left.credentialVersion === right.credentialVersion;
}

/** From here on the binding may be used for collection. */
async function grantReads(client: pg.PoolClient, bindingId: string, collector: IdentityEvidenceCollector): Promise<void> {
  if (collector.metering) await client.query("UPDATE collector_bindings SET capability_version = $2 WHERE id = $1", [bindingId, collector.metering.grants]);
}

export type UpgradeOutcome =
  | { accountId: string; outcome: "upgraded"; evidenceId: string }
  | { accountId: string; outcome: "review_required"; reviewId: string };

function samePosts(left: DeclaredPost[], right: DeclaredPost[]): boolean {
  const key = (posts: DeclaredPost[]) => JSON.stringify([...posts].map((post) => [post.postId, post.externalPostId]).sort());
  return key(left) === key(right);
}

/**
 * Upgrade an unverified manual stub using provider-verified evidence.
 * The evidence collector is built from the stub's own stored provider login; it resolves the
 * authenticated profile and the author of each declared post. Caller-declared identities and
 * authorship are never trusted on their own.
 */
export async function upgradeManualAccount(
  pool: pg.Pool,
  input: {
    actorUserId: string;
    scopeId: string;
    accountId: string;
    keyring: CredentialKeyring;
    adapter: IdentityEvidenceAdapter;
    posts: Array<{ postId: string; externalPostId: string }>;
  },
): Promise<UpgradeOutcome> {
  const posts = input.posts.map((post) => ({ postId: postUuid(post.postId), externalPostId: token(post.externalPostId, "external", 200) }));
  if (new Set(posts.map((post) => post.postId)).size !== posts.length) throw new ContractError("VALIDATION_ERROR");
  if (new Set(posts.map((post) => post.externalPostId)).size !== posts.length) throw new ContractError("VALIDATION_ERROR");
  // Authorize and check the stub and its stored login before any provider request.
  const login = await withTransaction(pool, async (client) => {
    const locked = await lockStub(client, input, posts);
    await assertOutboundAllowed(client);
    return locked;
  });
  const { collector, identity, authors } = await askPlatform(pool, input, login, posts.map((post) => post.externalPostId));
  const authorship = verifyDeclaredAuthorship(identity, posts.map((post) => post.externalPostId), authors);
  const verified = posts.filter((post) => authorship.verified.includes(post.externalPostId));
  const record = { scopeId: input.scopeId, accountId: input.accountId, actorUserId: input.actorUserId, collector };
  if (authorship.rejected.length > 0) {
    const rejected = posts.filter((post) => authorship.rejected.includes(post.externalPostId)).map((post) => post.postId);
    await recordRejection(pool, { ...record, outcome: "AUTHOR_MISMATCH", verified, rejected });
    throw new ContractError("VALIDATION_ERROR");
  }
  let foreign = false;
  try {
    return await withTransaction(pool, async (client) => {
      // Profile lock before account lock, the same order as OAuth completion.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [profileKey(identity)]);
      const current = await lockStub(client, input, posts);
      // A disconnect, relink or replaced login while the provider answered invalidates the evidence.
      if (!sameLogin(current, login)) throw new ContractError("CONFLICT");
      const account = current.account;
      const owner = await client.query<{ id: string; account_id: string | null; scope_id: string | null }>(
        `SELECT social_profiles.id, scope_accounts.id AS account_id, scope_accounts.scope_id
         FROM social_profiles
         LEFT JOIN scope_accounts ON scope_accounts.social_profile_id = social_profiles.id
         WHERE social_profiles.platform = $1 AND social_profiles.identity_namespace = $2
           AND social_profiles.external_account_id = $3 AND social_profiles.entity_type = $4
         FOR UPDATE OF social_profiles`,
        [identity.platform, identity.identityNamespace, identity.externalAccountId, identity.entityType],
      );
      const claimed = owner.rows[0];
      if (claimed?.account_id && claimed.scope_id !== input.scopeId) {
        foreign = true;
        throw new ContractError("ACCOUNT_OWNERSHIP_CONFLICT");
      }
      if (claimed?.account_id) {
        // A same-scope account already owns the profile: open an explicit review, never merge silently.
        const pending = await client.query<{ id: string; target_account_id: string; verified_posts: DeclaredPost[] }>(
          "SELECT id, target_account_id, verified_posts FROM account_identity_evidence WHERE account_id = $1 AND scope_id = $2 AND review_status = 'PENDING'",
          [account.id, input.scopeId],
        );
        const open = pending.rows[0];
        if (open) {
          if (open.target_account_id !== claimed.account_id || !samePosts(open.verified_posts, verified)) throw new ContractError("CONFLICT");
          return { accountId: account.id, outcome: "review_required" as const, reviewId: open.id };
        }
        const reviewId = await recordEvidence(client, {
          ...record, outcome: "REVIEW_REQUIRED", socialProfileId: claimed.id, targetAccountId: claimed.account_id, verified,
        });
        return { accountId: account.id, outcome: "review_required" as const, reviewId };
      }
      const bound = await bindVerifiedIdentity(client, { actorUserId: input.actorUserId, scopeId: input.scopeId, identity, intendedAccountId: account.id });
      await grantReads(client, login.bindingId, collector);
      try {
        for (const post of verified) {
          const updated = await client.query(
            `UPDATE posts SET external_post_id = $4
             WHERE id = $1::uuid AND account_id = $2 AND scope_id = $3 AND (external_post_id IS NULL OR external_post_id = $4)`,
            [post.postId, account.id, input.scopeId, post.externalPostId],
          );
          if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
        }
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "23505") throw new ContractError("CONFLICT");
        throw error;
      }
      const profile = await client.query<{ social_profile_id: string }>("SELECT social_profile_id FROM scope_accounts WHERE id = $1 AND scope_id = $2", [account.id, input.scopeId]);
      const evidenceId = await recordEvidence(client, { ...record, outcome: "VERIFIED", socialProfileId: profile.rows[0]!.social_profile_id, verified });
      await audit(client, input.scopeId, input.actorUserId, "account.upgrade", [bound.accountId, ...verified.map((post) => post.postId)]);
      return { accountId: bound.accountId, outcome: "upgraded" as const, evidenceId };
    });
  } catch (error) {
    // The generic conflict never names the owning scope; the evidence row omits the foreign profile.
    if (foreign) await recordRejection(pool, { ...record, outcome: "OWNERSHIP_CONFLICT", verified });
    throw error;
  }
}

/**
 * Puts a verified account back to work after a disconnect or a refused login. The platform must name exactly the
 * profile this account owns. Any other profile is refused and the login that was saved for it is removed.
 */
async function reconnectVerifiedAccount(pool: pg.Pool, input: { actorUserId: string; scopeId: string; accountId: string; keyring: CredentialKeyring; adapter: IdentityEvidenceAdapter }): Promise<{ accountId: string; outcome: "reconnected" }> {
  const login = await withTransaction(pool, async (client) => {
    const locked = await lockReturning(client, input);
    await assertOutboundAllowed(client);
    return locked;
  });
  const { collector, identity } = await askPlatform(pool, input, login, []);
  const { account } = login;
  const own = account.profile_platform === identity.platform && account.identity_namespace === identity.identityNamespace
    && account.external_account_id === identity.externalAccountId && account.entity_type === identity.entityType;
  await withTransaction(pool, async (client) => {
    if (own) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [profileKey(identity)]);
    if (!sameLogin(await lockReturning(client, input), login)) throw new ContractError("CONFLICT");
    if (!own) {
      await retireStubLogin(client, input.scopeId, account.id);
      await recordEvidence(client, { ...input, collector, outcome: "OWNERSHIP_CONFLICT" });
      return;
    }
    await bindVerifiedIdentity(client, { actorUserId: input.actorUserId, scopeId: input.scopeId, identity, intendedAccountId: account.id });
    await grantReads(client, login.bindingId, collector);
    // Reading starts again from the top of the list.
    await client.query("UPDATE scope_accounts SET discovery_checkpoint = NULL WHERE id = $1 AND scope_id = $2 AND discovery_checkpoint IS NOT NULL", [account.id, input.scopeId]);
    await recordEvidence(client, { ...input, collector, outcome: "VERIFIED", socialProfileId: account.social_profile_id });
    await audit(client, input.scopeId, input.actorUserId, "account.reconnect", [account.id]);
  });
  if (!own) throw new ContractError("ACCOUNT_OWNERSHIP_CONFLICT");
  return { accountId: account.id, outcome: "reconnected" };
}

/** Asks the platform whose login was saved, then verifies a handwritten row or reconnects a verified account. */
export async function verifySavedLogin(pool: pg.Pool, input: Parameters<typeof upgradeManualAccount>[1]): Promise<UpgradeOutcome | { accountId: string; outcome: "reconnected" }> {
  const { verified, open } = await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await lockAccount(client, input.scopeId, input.accountId);
    const review = await client.query<{ id: string }>("SELECT id FROM account_identity_evidence WHERE account_id = $1 AND scope_id = $2 AND review_status = 'PENDING'", [account.id, input.scopeId]);
    return { verified: account.identity_status === "VERIFIED", open: review.rows[0]?.id };
  });
  // The answer is already known and waits for a decision: asking again would only cost.
  if (open) return { accountId: input.accountId, outcome: "review_required", reviewId: open };
  if (!verified) return upgradeManualAccount(pool, input);
  // The posts of a verified account come from the platform; there is nothing to match by hand.
  if (input.posts.length > 0) throw new ContractError("VALIDATION_ERROR");
  return reconnectVerifiedAccount(pool, input);
}

export interface AccountReview { reviewId: string; accountId: string; targetAccountId: string; matchedPosts: number; /** Follower counts typed on the first account. */ followerReadings: number; openedAt: string }

/** Open questions about two accounts in this scope that belong to one profile. */
export async function listAccountReviews(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<AccountReview[]> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; account_id: string; target_account_id: string; matched: number; followers: number; created_at: Date }>(
      `SELECT id, account_id, target_account_id, jsonb_array_length(verified_posts) AS matched, created_at,
              (SELECT count(*)::int FROM account_snapshots s WHERE s.account_id = account_identity_evidence.account_id AND s.scope_id = $1 AND s.trust = 'SELF_REPORTED' AND ${inEffect("account_snapshots", "s")}) AS followers
       FROM account_identity_evidence
       WHERE scope_id = $1 AND review_status = 'PENDING' ORDER BY created_at, id LIMIT 100`,
      [input.scopeId],
    );
    return rows.rows.map((row) => ({ reviewId: row.id, accountId: row.account_id, targetAccountId: row.target_account_id, matchedPosts: row.matched, followerReadings: row.followers, openedAt: row.created_at.toISOString() }));
  });
}

interface SnapshotRow {
  id: string;
  observation_key: string;
  source_kind: "MANUAL" | "IMPORT";
  trust: string;
  supersedes_snapshot_id: string | null;
}

const SNAPSHOT_COPY_COLUMNS = [
  "observed_at", "collected_at", "provider_measured_at", "measurement_kind", "period_start", "period_end", "source_kind", "trust",
  "source_version", "metric_schema_version", "quality", "metric_metadata", "impressions", "views", "reach", "likes", "replies",
  "comments", "reposts", "quotes", "bookmarks", "clicks", "profile_visits", "shares", "saves",
].join(", ");

/** Withdrawn readings and all they replaced. They are not copied; the original post keeps them. */
const WITHDRAWN_CHAIN = (postId: string) => `WITH RECURSIVE gone AS (
  SELECT id, supersedes_snapshot_id FROM post_snapshots WHERE post_id = ${postId} AND withdrawn
  UNION ALL SELECT earlier.id, earlier.supersedes_snapshot_id FROM post_snapshots earlier JOIN gone ON earlier.id = gone.supersedes_snapshot_id)`;

async function retireStubLogin(client: pg.PoolClient, scopeId: string, accountId: string): Promise<void> {
  await client.query("UPDATE scope_accounts SET generation = generation + 1 WHERE id = $1 AND scope_id = $2", [accountId, scopeId]);
  await client.query("UPDATE oauth_attempts SET consumed_at = clock_timestamp() WHERE intended_account_id = $1 AND scope_id = $2 AND consumed_at IS NULL", [accountId, scopeId]);
  await client.query(
    `UPDATE collector_bindings SET status = 'SUPERSEDED', superseded_at = clock_timestamp()
     WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL`,
    [accountId, scopeId],
  );
  await client.query(
    `UPDATE credentials SET revoked_at = clock_timestamp(), refresh_lease_owner = NULL, refresh_lease_until = NULL
     WHERE account_id = $1 AND scope_id = $2 AND revoked_at IS NULL`,
    [accountId, scopeId],
  );
}

/**
 * Decide a same-scope duplicate review. Approval imports only provider-verified posts into the
 * account that owns the profile. Copies keep their self-reported provenance and observation times;
 * the stub keeps its originals, which are marked MERGED, as lineage.
 */
export async function decideAccountReview(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; reviewId: string; decision: "approve" | "reject" },
): Promise<{ status: "APPROVED" | "REJECTED"; importedPosts: number; importedSnapshots: number; /** Readings not copied, because the post already has one for that time. */ snapshotsLeft: number; importedFollowers: number; /** Counts not copied, because the other account has its own for that time. */ followersLeft: number }> {
  if (input.decision !== "approve" && input.decision !== "reject") throw new ContractError("VALIDATION_ERROR");
  const reviewId = postUuid(input.reviewId);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const peek = await client.query<{ account_id: string; target_account_id: string }>(
      "SELECT account_id, target_account_id FROM account_identity_evidence WHERE id = $1 AND scope_id = $2 AND outcome = 'REVIEW_REQUIRED'",
      [reviewId, input.scopeId],
    );
    if (!peek.rows[0]) throw new ContractError("NOT_FOUND");
    // Accounts first, in id order, then the review row: the same order an upgrade uses.
    for (const id of [peek.rows[0].account_id, peek.rows[0].target_account_id].sort()) await lockAccount(client, input.scopeId, id);
    const found = await client.query<{ id: string; account_id: string; target_account_id: string; social_profile_id: string; review_status: string; verified_posts: DeclaredPost[] }>(
      `SELECT id, account_id, target_account_id, social_profile_id, review_status, verified_posts
       FROM account_identity_evidence WHERE id = $1 AND scope_id = $2 AND outcome = 'REVIEW_REQUIRED' FOR UPDATE`,
      [reviewId, input.scopeId],
    );
    const review = found.rows[0];
    if (!review) throw new ContractError("NOT_FOUND");
    if (review.review_status !== "PENDING") throw new ContractError("CONFLICT");
    const stub = await lockAccount(client, input.scopeId, review.account_id);
    const target = await lockAccount(client, input.scopeId, review.target_account_id);
    // Either way the stub's provider login belongs to a profile another account owns: retire it, as disconnect does.
    await retireStubLogin(client, input.scopeId, stub.id);
    if (input.decision === "reject") {
      await client.query(
        "UPDATE account_identity_evidence SET review_status = 'REJECTED', decided_by_user_id = $2, decided_at = clock_timestamp() WHERE id = $1",
        [review.id, input.actorUserId],
      );
      await audit(client, input.scopeId, input.actorUserId, "account.review_reject", [review.account_id, review.id]);
      return { status: "REJECTED" as const, importedPosts: 0, importedSnapshots: 0, snapshotsLeft: 0, importedFollowers: 0, followersLeft: 0 };
    }
    if (stub.identity_status !== "UNVERIFIED" || target.identity_status !== "VERIFIED" || target.social_profile_id !== review.social_profile_id) {
      throw new ContractError("CONFLICT");
    }
    await assertStubPosts(client, input.scopeId, stub.id, review.verified_posts);
    const generation = await client.query<{ generation: number }>("SELECT generation FROM scope_accounts WHERE id = $1 AND scope_id = $2", [target.id, input.scopeId]);
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at)
       VALUES ($1, $2, $3, 'REVIEW_IMPORT', $4, $5, $6, 'SUCCEEDED', clock_timestamp(), clock_timestamp())`,
      [runId, input.scopeId, target.id, input.actorUserId, `review-import:${review.id}`, generation.rows[0]!.generation],
    );
    const imported: Array<{ sourcePostId: string; targetPostId: string; snapshots: Array<[string, string]> }> = [];
    let importedSnapshots = 0, snapshotsLeft = 0;
    for (const declared of review.verified_posts) {
      const source = await client.query<{ manual_dedup_key: string | null; canonical_url: string | null; published_at: Date | null; discovered_at: Date; content_metadata: Record<string, unknown>; metadata_source: string }>(
        "SELECT manual_dedup_key, canonical_url, published_at, discovered_at, content_metadata, metadata_source FROM posts WHERE id = $1 AND account_id = $2 AND scope_id = $3 FOR UPDATE",
        [declared.postId, stub.id, input.scopeId],
      );
      const post = source.rows[0]!;
      const existing = await client.query<{ id: string; deletion_state: string }>(
        "SELECT id, deletion_state FROM posts WHERE account_id = $1 AND scope_id = $2 AND external_post_id = $3",
        [target.id, input.scopeId, declared.externalPostId],
      );
      if (existing.rows[0] && existing.rows[0].deletion_state !== "ACTIVE") throw new ContractError("CONFLICT");
      const lineage = { importedFrom: { accountId: stub.id, postId: declared.postId, reviewId: review.id } };
      // A post of the owning account that states this number, or links to it, is the same post.
      const stated = existing.rows[0] ? undefined : (await knownPosts(client, input.scopeId, target.id)).find((item) => item.state === "ACTIVE" && item.external === null && (item.stated ?? xNumberOf(item.url)) === declared.externalPostId);
      let targetPostId = existing.rows[0]?.id ?? stated?.id;
      if (!targetPostId && post.manual_dedup_key !== null) {
        // The owning account may already track this post manually under the same key: merge into it,
        // never create a second active post for the same content.
        const same = await client.query<{ id: string; external_post_id: string | null; reported_post_id: string | null; canonical_url: string | null }>(
          "SELECT id, external_post_id, reported_post_id, canonical_url FROM posts WHERE account_id = $1 AND scope_id = $2 AND manual_dedup_key = $3 AND deletion_state = 'ACTIVE' FOR UPDATE",
          [target.id, input.scopeId, post.manual_dedup_key],
        );
        const match = same.rows[0];
        if (match) {
          // A different provider id needs a person to resolve it. A removed post gave its name up.
          const number = match.external_post_id ?? match.reported_post_id ?? xNumberOf(match.canonical_url);
          if (number !== null && number !== declared.externalPostId) throw new ContractError("CONFLICT");
          targetPostId = match.id;
        }
      }
      if (targetPostId) {
        await client.query(
          `UPDATE posts SET external_post_id = $3, content_metadata = content_metadata || $4::jsonb WHERE id = $1 AND account_id = $2`,
          [targetPostId, target.id, declared.externalPostId, JSON.stringify(lineage)],
        );
      } else {
        // A copied post stays self-reported, so it may be older than the cutoff; collection leaves it alone (decision 0028).
        targetPostId = randomUUID();
        await client.query(
          `INSERT INTO posts (id, scope_id, account_id, external_post_id, manual_dedup_key, canonical_url, published_at, discovered_at, content_metadata, metadata_source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
          [
            targetPostId, input.scopeId, target.id, declared.externalPostId, post.manual_dedup_key, post.canonical_url,
            post.published_at, post.discovered_at, JSON.stringify({ ...post.content_metadata, ...lineage }), post.metadata_source,
          ],
        );
      }
      // Copied observations must not precede the target post's publication time.
      const timing = await client.query<{ conflict: boolean }>(
        `${WITHDRAWN_CHAIN("$2")} SELECT EXISTS (SELECT 1 FROM post_snapshots, posts WHERE posts.id = $1 AND post_snapshots.post_id = $2 AND posts.published_at IS NOT NULL
           AND post_snapshots.observed_at < posts.published_at AND post_snapshots.id NOT IN (SELECT id FROM gone)) AS conflict`,
        [targetPostId, declared.postId],
      );
      if (timing.rows[0]!.conflict) throw new ContractError("CONFLICT");
      const snapshots = await client.query<SnapshotRow>(
        `${WITHDRAWN_CHAIN("$1")} SELECT id, observation_key, source_kind, trust, supersedes_snapshot_id FROM post_snapshots
         WHERE post_id = $1 AND account_id = $2 AND scope_id = $3 AND id NOT IN (SELECT id FROM gone)
           AND NOT EXISTS (SELECT 1 FROM post_snapshots there WHERE there.post_id = $4 AND there.observed_at = post_snapshots.observed_at AND there.trust = 'SELF_REPORTED' AND ${inEffect("post_snapshots", "there")})
         ORDER BY observed_at, collected_at, id`,
        // One self-reported reading per moment (decision 0025): the owning account's own stays, the original keeps the other.
        [declared.postId, stub.id, input.scopeId, targetPostId],
      );
      // Copy in dependency order so every copied correction points at its copied predecessor.
      const copies = new Map<string, string>();
      let remaining = snapshots.rows;
      while (remaining.length > 0) {
        const ready = remaining.filter((snapshot) => snapshot.supersedes_snapshot_id === null || copies.has(snapshot.supersedes_snapshot_id));
        if (ready.length === 0) throw new ContractError("CONFLICT");
        for (const snapshot of ready) {
          if (snapshot.trust !== "SELF_REPORTED" || (snapshot.source_kind !== "MANUAL" && snapshot.source_kind !== "IMPORT")) throw new ContractError("CONFLICT");
          const copyId = randomUUID();
          await client.query(
            `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, supersedes_snapshot_id, ${SNAPSHOT_COPY_COLUMNS})
             SELECT $1, scope_id, $2, $3, $4, $5, $6, $7, ${SNAPSHOT_COPY_COLUMNS} FROM post_snapshots WHERE id = $8`,
            [
              copyId, target.id, targetPostId, await manualBinding(client, input.scopeId, target.id, snapshot.source_kind), runId,
              createHash("sha256").update(JSON.stringify(["review-import", review.id, snapshot.observation_key])).digest("hex"),
              snapshot.supersedes_snapshot_id ? copies.get(snapshot.supersedes_snapshot_id) : null, snapshot.id,
            ],
          );
          copies.set(snapshot.id, copyId);
        }
        remaining = remaining.filter((snapshot) => !copies.has(snapshot.id));
      }
      importedSnapshots += copies.size;
      const counting = await client.query<{ id: string }>(`SELECT id FROM post_snapshots s WHERE post_id = $1 AND scope_id = $2 AND trust = 'SELF_REPORTED' AND ${inEffect("post_snapshots", "s")}`, [declared.postId, input.scopeId]);
      snapshotsLeft += counting.rows.filter((row) => !copies.has(row.id)).length;
      await client.query("UPDATE posts SET deletion_state = 'MERGED' WHERE id = $1 AND account_id = $2 AND scope_id = $3", [declared.postId, stub.id, input.scopeId]);
      imported.push({ sourcePostId: declared.postId, targetPostId, snapshots: [...copies.entries()] });
    }
    const followers = await copyFollowerReadings(client, { scopeId: input.scopeId, from: stub.id, to: target.id, runId, reviewId: review.id });
    await client.query(
      `UPDATE account_identity_evidence SET review_status = 'APPROVED', decided_by_user_id = $2, decided_at = clock_timestamp(), imported = $3::jsonb
       WHERE id = $1`,
      [review.id, input.actorUserId, JSON.stringify(imported)],
    );
    await audit(client, input.scopeId, input.actorUserId, "account.review_import", [stub.id, target.id, review.id]);
    return { status: "APPROVED" as const, importedPosts: imported.length, importedSnapshots, snapshotsLeft, ...followers };
  });
}
