import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { authorize, type ActorAccess } from "./access.js";
import { decryptString, encryptString } from "./crypto.js";

const LEASE_MS = 30_000;

export interface StoredCredential {
  credentialId: string;
  bindingId: string;
  credentialVersion: number;
  keyVersion: string;
}

export interface RefreshLease {
  credentialId: string;
  bindingId: string;
  leaseEpoch: number;
  credentialVersion: number;
  accountGeneration: number;
  refreshToken: string;
}

export interface AccountHealth {
  accountId: string;
  platform: string;
  displayHandle: string | null;
  displayName: string | null;
  identityStatus: string;
  connectionStatus: string;
  collectionMode: "manual" | "automatic";
  credentialHealth: "NONE" | "USABLE" | "REVOKED" | "REAUTH";
  capabilityVersion: string | null;
  allowedActions: string[];
  lastCollectedAt: string | null;
}

function openSecret(key: string, payload: Buffer): string {
  try {
    return decryptString(key, payload);
  } catch {
    throw new ContractError("REAUTH_REQUIRED");
  }
}

function actionsFor(role: ActorAccess["role"]): string[] {
  if (role === "MEMBER") return ["read", "refresh"];
  return ["read", "refresh", "manage_connector", "disconnect"];
}

async function audit(client: pg.PoolClient, scopeId: string, actorUserId: string, action: string, targetIds: string[]): Promise<void> {
  await insertAuditEvent(client, { scopeId, actorUserId, action, targetIds, operationId: randomUUID() });
}

export async function storeOfficialCredential(
  pool: pg.Pool,
  input: {
    actorUserId: string;
    scopeId: string;
    accountId: string;
    accessToken: string;
    refreshToken?: string | null;
    encryptionKey: string;
    keyId: string;
    capabilityVersion: string;
    adapterVersion: string;
  },
): Promise<StoredCredential> {
  if (!input.accessToken || !input.keyId || !input.capabilityVersion || !input.adapterVersion) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await client.query<{ identity_status: string; connection_status: string }>(
      "SELECT identity_status, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [input.accountId, input.scopeId],
    );
    const row = account.rows[0];
    if (!row || row.identity_status !== "VERIFIED" || row.connection_status === "DELETING") throw new ContractError("CONFLICT");
    if (row.connection_status !== "ACTIVE") {
      await client.query(
        "UPDATE scope_accounts SET connection_status = 'ACTIVE', generation = generation + 1 WHERE id = $1 AND scope_id = $2",
        [input.accountId, input.scopeId],
      );
    }
    await client.query(
      `UPDATE collector_bindings SET status = 'SUPERSEDED', superseded_at = clock_timestamp()
       WHERE account_id = $1 AND scope_id = $2 AND superseded_at IS NULL`,
      [input.accountId, input.scopeId],
    );
    await client.query(
      `UPDATE credentials SET revoked_at = clock_timestamp(), refresh_lease_owner = NULL, refresh_lease_until = NULL
       WHERE account_id = $1 AND scope_id = $2 AND revoked_at IS NULL`,
      [input.accountId, input.scopeId],
    );
    const bindingId = randomUUID();
    await client.query(
      `INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
       VALUES ($1, $2, $3, 'OFFICIAL_API', $4, $5, 'ACTIVE')`,
      [bindingId, input.scopeId, input.accountId, input.adapterVersion, input.capabilityVersion],
    );
    const credentialId = randomUUID();
    await client.query(
      `INSERT INTO credentials (id, scope_id, account_id, binding_id, access_ciphertext, refresh_ciphertext, encryption_key_version, credential_version, granted_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8)`,
      [
        credentialId,
        input.scopeId,
        input.accountId,
        bindingId,
        encryptString(input.encryptionKey, input.accessToken),
        input.refreshToken ? encryptString(input.encryptionKey, input.refreshToken) : null,
        input.keyId,
        input.actorUserId,
      ],
    );
    await audit(client, input.scopeId, input.actorUserId, "credential.store", [credentialId]);
    return { credentialId, bindingId, credentialVersion: 1, keyVersion: input.keyId };
  });
}

export async function claimRefreshLease(
  pool: pg.Pool,
  input: { credentialId: string; scopeId: string; workerId: string; encryptionKey: string; now?: Date },
): Promise<RefreshLease> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    // Use the same account-before-credential order as disconnect/replacement.
    await client.query(`SELECT scope_accounts.id FROM scope_accounts JOIN credentials ON credentials.account_id = scope_accounts.id AND credentials.scope_id = scope_accounts.scope_id
      WHERE credentials.id = $1 AND credentials.scope_id = $2 FOR UPDATE OF scope_accounts`, [input.credentialId, input.scopeId]);
    const credential = await client.query<{
      id: string; binding_id: string; refresh_ciphertext: Buffer | null; credential_version: number;
      refresh_lease_owner: string | null; refresh_lease_epoch: number | null; refresh_lease_until: Date | null;
      revoked_at: Date | null; account_id: string;
    }>(
      `SELECT id, binding_id, refresh_ciphertext, credential_version, refresh_lease_owner, refresh_lease_epoch, refresh_lease_until, revoked_at, account_id
       FROM credentials WHERE id = $1 AND scope_id = $2 FOR UPDATE`,
      [input.credentialId, input.scopeId],
    );
    const row = credential.rows[0];
    if (!row || row.revoked_at || !row.refresh_ciphertext) throw new ContractError("REAUTH_REQUIRED");
    const account = await client.query<{ generation: number; connection_status: string }>(
      "SELECT generation, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [row.account_id, input.scopeId],
    );
    if (!account.rows[0] || account.rows[0].connection_status !== "ACTIVE") {
      throw new ContractError("REAUTH_REQUIRED");
    }
    // Expiry does not prove a one-use refresh token was never dispatched.
    // Only persistence of the captured result or reconnection can recover it.
    if (row.refresh_lease_owner) throw new ContractError(row.refresh_lease_until && row.refresh_lease_until > now ? "CONFLICT" : "REAUTH_REQUIRED");
    const leaseEpoch = (row.refresh_lease_epoch ?? 0) + 1;
    await client.query(
      `UPDATE credentials SET refresh_lease_owner = $3, refresh_lease_epoch = $4, refresh_lease_until = $5
       WHERE id = $1 AND scope_id = $2`,
      [row.id, input.scopeId, input.workerId, leaseEpoch, new Date(now.getTime() + LEASE_MS)],
    );
    return {
      credentialId: row.id,
      bindingId: row.binding_id,
      leaseEpoch,
      credentialVersion: row.credential_version,
      accountGeneration: account.rows[0].generation,
      refreshToken: openSecret(input.encryptionKey, row.refresh_ciphertext),
    };
  });
}

export async function commitRefresh(
  pool: pg.Pool,
  input: {
    credentialId: string;
    scopeId: string;
    workerId: string;
    leaseEpoch: number;
    credentialVersion: number;
    accountGeneration: number;
    outcome: "SUCCEEDED" | "PERSIST_CAPTURED" | "REJECTED" | "UNCERTAIN";
    accessToken?: string;
    refreshToken?: string;
    encryptionKey: string;
    keyId: string;
  },
): Promise<{ applied: boolean }> {
  return withTransaction(pool, async (client) => {
    // Use the same account-before-credential order as disconnect/replacement.
    await client.query(`SELECT scope_accounts.id FROM scope_accounts JOIN credentials ON credentials.account_id = scope_accounts.id AND credentials.scope_id = scope_accounts.scope_id
      WHERE credentials.id = $1 AND credentials.scope_id = $2 FOR UPDATE OF scope_accounts`, [input.credentialId, input.scopeId]);
    const credential = await client.query<{
      id: string; account_id: string; binding_id: string; credential_version: number; refresh_lease_owner: string | null;
      refresh_lease_epoch: number | null; revoked_at: Date | null; access_ciphertext: Buffer;
    }>(
      `SELECT id, account_id, binding_id, credential_version, refresh_lease_owner, refresh_lease_epoch, revoked_at, access_ciphertext
       FROM credentials WHERE id = $1 AND scope_id = $2 FOR UPDATE`,
      [input.credentialId, input.scopeId],
    );
    const row = credential.rows[0];
    if (!row) throw new ContractError("NOT_FOUND");
    const account = await client.query<{ generation: number; connection_status: string }>(
      "SELECT generation, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [row.account_id, input.scopeId],
    );
    const binding = await client.query<{ superseded_at: Date | null }>(
      "SELECT superseded_at FROM collector_bindings WHERE id = $1 AND account_id = $2 AND scope_id = $3",
      [row.binding_id, row.account_id, input.scopeId],
    );
    const current = account.rows[0];
    const stale = !current
      || row.revoked_at !== null
      || binding.rows[0]?.superseded_at !== null
      || row.refresh_lease_owner !== input.workerId
      || row.refresh_lease_epoch !== input.leaseEpoch
      || row.credential_version !== input.credentialVersion
      || current.generation !== input.accountGeneration
      || current.connection_status === "DISCONNECTED"
      || current.connection_status === "DELETING";
    const attemptId = randomUUID();
    if (stale) {
      await client.query(
        `INSERT INTO credential_refresh_attempts (id, credential_id, account_id, scope_id, credential_version, account_generation, lease_owner, lease_epoch, dispatched_at, outcome, recovery_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), 'STALE', 'RECONNECT')`,
        [attemptId, row.id, row.account_id, input.scopeId, input.credentialVersion, input.accountGeneration, input.workerId, input.leaseEpoch],
      );
      return { applied: false };
    }
    if (input.outcome === "SUCCEEDED" || input.outcome === "PERSIST_CAPTURED") {
      if (!input.accessToken || !input.refreshToken) throw new ContractError("VALIDATION_ERROR");
      await client.query(
        `UPDATE credentials SET access_ciphertext = $3, refresh_ciphertext = $4, encryption_key_version = $5,
           credential_version = credential_version + 1, refresh_lease_owner = NULL, refresh_lease_until = NULL
         WHERE id = $1 AND scope_id = $2`,
        [row.id, input.scopeId, encryptString(input.encryptionKey, input.accessToken), encryptString(input.encryptionKey, input.refreshToken), input.keyId],
      );
    } else {
      await client.query(
        `UPDATE scope_accounts SET connection_status = 'REAUTH_REQUIRED' WHERE id = $1 AND scope_id = $2 AND connection_status = 'ACTIVE'`,
        [row.account_id, input.scopeId],
      );
      await client.query(
        "UPDATE credentials SET refresh_lease_owner = NULL, refresh_lease_until = NULL WHERE id = $1 AND scope_id = $2",
        [row.id, input.scopeId],
      );
    }
    await client.query(
      `INSERT INTO credential_refresh_attempts (id, credential_id, account_id, scope_id, credential_version, account_generation, lease_owner, lease_epoch, dispatched_at, outcome, recovery_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), $9, $10)`,
      [attemptId, row.id, row.account_id, input.scopeId, row.credential_version, current.generation, input.workerId, input.leaseEpoch, input.outcome, input.outcome === "REJECTED" ? "REAUTH" : input.outcome === "UNCERTAIN" ? "RECONNECT" : "NONE"],
    );
    return { applied: true };
  });
}

export async function listAccountHealth(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<AccountHealth[]> {
  return withTransaction(pool, async (client) => {
    const actor = await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{
      id: string; platform: string; display_handle: string | null; display_name: string | null;
      identity_status: string; connection_status: string; capability_version: string | null;
      revoked_at: Date | null; credential_id: string | null; last_collected_at: Date | null;
    }>(
      `SELECT scope_accounts.id, scope_accounts.platform, scope_accounts.display_handle, scope_accounts.display_name,
              scope_accounts.identity_status, scope_accounts.connection_status, bindings.capability_version,
              credentials.revoked_at, credentials.id AS credential_id,
              (SELECT max(finished_at) FROM collection_runs WHERE collection_runs.account_id = scope_accounts.id AND collection_runs.state = 'SUCCEEDED') AS last_collected_at
       FROM scope_accounts
       LEFT JOIN LATERAL (SELECT * FROM collector_bindings WHERE account_id = scope_accounts.id AND scope_id = scope_accounts.scope_id AND superseded_at IS NULL
         ORDER BY (source_kind = 'OFFICIAL_API') DESC, created_at DESC, id LIMIT 1) AS bindings ON true
       LEFT JOIN credentials ON credentials.binding_id = bindings.id AND credentials.revoked_at IS NULL
       WHERE scope_accounts.scope_id = $1
       ORDER BY scope_accounts.created_at, scope_accounts.id`,
      [input.scopeId],
    );
    return rows.rows.map((row) => healthFrom(row, actor.role));
  });
}

function healthFrom(row: {
  id: string; platform: string; display_handle: string | null; display_name: string | null;
  identity_status: string; connection_status: string; capability_version: string | null;
  revoked_at: Date | null; credential_id: string | null; last_collected_at: Date | null;
}, role: ActorAccess["role"]): AccountHealth {
  const credentialHealth = row.connection_status === "REAUTH_REQUIRED"
    ? "REAUTH"
    : row.credential_id && !row.revoked_at
      ? "USABLE"
      : row.revoked_at
        ? "REVOKED"
        : "NONE";
  return {
    accountId: row.id,
    platform: row.platform,
    displayHandle: row.display_handle,
    displayName: row.display_name,
    identityStatus: row.identity_status,
    connectionStatus: row.connection_status,
    collectionMode: row.connection_status === "MANUAL_ONLY" ? "manual" : "automatic",
    credentialHealth,
    capabilityVersion: row.capability_version,
    allowedActions: actionsFor(role),
    lastCollectedAt: row.last_collected_at ? row.last_collected_at.toISOString() : null,
  };
}
