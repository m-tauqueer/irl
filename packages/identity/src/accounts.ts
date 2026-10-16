import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { authorize } from "./access.js";
import { encryptString, randomToken, sha256 } from "./crypto.js";

const INSTALLATION_ID = "00000000-0000-4000-8000-000000000001";
const OAUTH_TTL_MS = 10 * 60 * 1000;
const PLATFORMS = new Set(["x", "linkedin", "instagram", "reddit"]);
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

export async function createManualStub(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; platform: string; displayHandle?: string | null; displayName?: string | null },
): Promise<{ accountId: string }> {
  const platform = token(input.platform, "platform", 32);
  const displayHandle = optionalLabel(input.displayHandle, 80);
  const displayName = optionalLabel(input.displayName, 120);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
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

export async function renameAccountDisplay(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; displayHandle?: string | null; displayName?: string | null },
): Promise<void> {
  const displayHandle = optionalLabel(input.displayHandle, 80);
  const displayName = optionalLabel(input.displayName, 120);
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await lockAccount(client, input.scopeId, input.accountId);
    await client.query(
      "UPDATE scope_accounts SET display_handle = $3, display_name = $4 WHERE id = $1 AND scope_id = $2",
      [account.id, input.scopeId, displayHandle, displayName],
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

export async function upgradeManualAccount(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; identity: VerifiedSocialIdentity; posts: Array<{ postId: string; externalPostId: string }> },
): Promise<{ accountId: string }> {
  const posts = input.posts.map((post) => ({ postId: postUuid(post.postId), externalPostId: token(post.externalPostId, "external", 200) }));
  if (new Set(posts.map((post) => post.postId)).size !== posts.length) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await lockAccount(client, input.scopeId, input.accountId);
    if (account.identity_status !== "UNVERIFIED") throw new ContractError("CONFLICT");
    if (posts.length > 0) {
      const owned = await client.query(
        "SELECT id FROM posts WHERE scope_id = $1 AND account_id = $2 AND id = ANY($3::uuid[])",
        [input.scopeId, account.id, posts.map((post) => post.postId)],
      );
      if (owned.rowCount !== posts.length) throw new ContractError("VALIDATION_ERROR");
    }
    const bound = await bindVerifiedIdentity(client, { actorUserId: input.actorUserId, scopeId: input.scopeId, identity: input.identity, intendedAccountId: account.id });
    try {
      for (const post of posts) {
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
    await audit(client, input.scopeId, input.actorUserId, "account.upgrade", [bound.accountId, ...posts.map((post) => post.postId)]);
    return { accountId: bound.accountId };
  });
}
