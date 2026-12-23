import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { X_LOGIN_PENDING } from "@ca/domain";
import { inEffect } from "./in-effect.js";
import { authorize, type ActorAccess } from "./access.js";
import { assertOutboundAllowed } from "./outbound.js";
import { CREDENTIAL_ENVELOPE_VERSION, openCredential, sealCredential, type CredentialBinding, type CredentialKeyring } from "./crypto.js";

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
  /** A login is saved, but the platform has not been asked whose it is. */
  loginPending: boolean;
  allowedActions: string[];
  /** Last successful automatic collection (any run that is not manual entry, import, correction or reviewed stub import). */
  lastCollectedAt: string | null;
  /** Last manual entry, import, correction or reviewed stub import. */
  lastManualEntryAt: string | null;
}

// Wrong key, tampering, a ciphertext moved from another row/field/version, or a retired key all fail closed.
export function openStoredSecret(keyring: CredentialKeyring, binding: CredentialBinding, payload: Buffer, stored: { envelopeVersion: number; keyId: string }): string {
  try {
    return openCredential(keyring, binding, payload, stored);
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
    keyring: CredentialKeyring;
    capabilityVersion: string;
    adapterVersion: string;
  },
): Promise<StoredCredential> {
  if (!input.accessToken || !input.capabilityVersion || !input.adapterVersion) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "manage_connector");
    const account = await client.query<{ identity_status: string; connection_status: string; platform: string }>(
      "SELECT identity_status, connection_status, platform FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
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
    const bound = { scopeId: input.scopeId, accountId: input.accountId, credentialId, provider: row.platform, credentialVersion: 1 };
    await client.query(
      `INSERT INTO credentials (id, scope_id, account_id, binding_id, access_ciphertext, refresh_ciphertext, encryption_key_version, envelope_version, credential_version, granted_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9)`,
      [
        credentialId,
        input.scopeId,
        input.accountId,
        bindingId,
        sealCredential(input.keyring, { ...bound, field: "access" }, input.accessToken),
        input.refreshToken ? sealCredential(input.keyring, { ...bound, field: "refresh" }, input.refreshToken) : null,
        input.keyring.activeKeyId,
        CREDENTIAL_ENVELOPE_VERSION,
        input.actorUserId,
      ],
    );
    await audit(client, input.scopeId, input.actorUserId, "credential.store", [credentialId]);
    return { credentialId, bindingId, credentialVersion: 1, keyVersion: input.keyring.activeKeyId };
  });
}

export async function claimRefreshLease(
  pool: pg.Pool,
  input: { credentialId: string; scopeId: string; workerId: string; keyring: CredentialKeyring; now?: Date },
): Promise<RefreshLease> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    // A lease is taken to call the provider.
    await assertOutboundAllowed(client);
    // Use the same account-before-credential order as disconnect/replacement.
    await client.query(`SELECT scope_accounts.id FROM scope_accounts JOIN credentials ON credentials.account_id = scope_accounts.id AND credentials.scope_id = scope_accounts.scope_id
      WHERE credentials.id = $1 AND credentials.scope_id = $2 FOR UPDATE OF scope_accounts`, [input.credentialId, input.scopeId]);
    const credential = await client.query<{
      id: string; binding_id: string; refresh_ciphertext: Buffer | null; credential_version: number;
      refresh_lease_owner: string | null; refresh_lease_epoch: number | null; refresh_lease_until: Date | null;
      revoked_at: Date | null; account_id: string; encryption_key_version: string; envelope_version: number;
    }>(
      `SELECT id, binding_id, refresh_ciphertext, credential_version, refresh_lease_owner, refresh_lease_epoch, refresh_lease_until, revoked_at, account_id,
              encryption_key_version, envelope_version
       FROM credentials WHERE id = $1 AND scope_id = $2 FOR UPDATE`,
      [input.credentialId, input.scopeId],
    );
    const row = credential.rows[0];
    if (!row || row.revoked_at || !row.refresh_ciphertext) throw new ContractError("REAUTH_REQUIRED");
    const account = await client.query<{ generation: number; connection_status: string; platform: string }>(
      "SELECT generation, connection_status, platform FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [row.account_id, input.scopeId],
    );
    if (!account.rows[0] || account.rows[0].connection_status !== "ACTIVE") {
      throw new ContractError("REAUTH_REQUIRED");
    }
    // Expiry does not prove a one-use refresh token was never dispatched.
    // Only persistence of the captured result or reconnection can recover it.
    if (row.refresh_lease_owner) throw new ContractError(row.refresh_lease_until && row.refresh_lease_until > now ? "CONFLICT" : "REAUTH_REQUIRED");
    // Open before taking the lease, so an unreadable secret never strands a lease.
    const refreshToken = openStoredSecret(input.keyring, {
      scopeId: input.scopeId, accountId: row.account_id, credentialId: row.id, provider: account.rows[0].platform,
      credentialVersion: row.credential_version, field: "refresh",
    }, row.refresh_ciphertext, { envelopeVersion: row.envelope_version, keyId: row.encryption_key_version });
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
      refreshToken,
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
    /** DEFERRED: the token was not used (no connection, or the provider asked to wait), so it stays valid. */
    outcome: "SUCCEEDED" | "PERSIST_CAPTURED" | "REJECTED" | "UNCERTAIN" | "DEFERRED";
    accessToken?: string;
    refreshToken?: string;
    /** When the new access token ends, if the provider said so. */
    expiresAt?: Date | null;
    keyring: CredentialKeyring;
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
    const account = await client.query<{ generation: number; connection_status: string; platform: string }>(
      "SELECT generation, connection_status, platform FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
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
      // The new secrets are bound to the version this update creates.
      const next = { scopeId: input.scopeId, accountId: row.account_id, credentialId: row.id, provider: current.platform, credentialVersion: row.credential_version + 1 };
      await client.query(
        `UPDATE credentials SET access_ciphertext = $3, refresh_ciphertext = $4, encryption_key_version = $5, envelope_version = $6,
           credential_version = credential_version + 1, refresh_lease_owner = NULL, refresh_lease_until = NULL, expires_at = $7
         WHERE id = $1 AND scope_id = $2`,
        [
          row.id, input.scopeId,
          sealCredential(input.keyring, { ...next, field: "access" }, input.accessToken),
          sealCredential(input.keyring, { ...next, field: "refresh" }, input.refreshToken),
          input.keyring.activeKeyId, CREDENTIAL_ENVELOPE_VERSION, input.expiresAt ?? null,
        ],
      );
    } else {
      if (input.outcome !== "DEFERRED") await client.query(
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
      revoked_at: Date | null; credential_id: string | null; last_collected_at: Date | null; last_manual_entry_at: Date | null;
    }>(
      `SELECT scope_accounts.id, scope_accounts.platform, scope_accounts.display_handle, scope_accounts.display_name,
              scope_accounts.identity_status, scope_accounts.connection_status, bindings.capability_version,
              credentials.revoked_at, credentials.id AS credential_id,
              (SELECT max(finished_at) FROM collection_runs WHERE collection_runs.account_id = scope_accounts.id AND collection_runs.scope_id = scope_accounts.scope_id AND collection_runs.state = 'SUCCEEDED'
                 AND collection_runs.trigger NOT IN ('MANUAL', 'IMPORT', 'CORRECTION', 'REVIEW_IMPORT', 'IDENTITY')) AS last_collected_at,
              (SELECT max(finished_at) FROM collection_runs WHERE collection_runs.account_id = scope_accounts.id AND collection_runs.scope_id = scope_accounts.scope_id AND collection_runs.state = 'SUCCEEDED'
                 AND collection_runs.trigger IN ('MANUAL', 'IMPORT', 'CORRECTION', 'REVIEW_IMPORT')
                 -- An entry counts while something it stored still does; a withdrawal is not an entry.
                 AND (EXISTS (SELECT 1 FROM post_snapshots s WHERE s.collection_run_id = collection_runs.id AND ${inEffect("post_snapshots", "s")})
                   OR EXISTS (SELECT 1 FROM account_snapshots s WHERE s.collection_run_id = collection_runs.id AND ${inEffect("account_snapshots", "s")})
                   OR NOT EXISTS (SELECT 1 FROM post_snapshots s WHERE s.collection_run_id = collection_runs.id UNION ALL SELECT 1 FROM account_snapshots s WHERE s.collection_run_id = collection_runs.id))) AS last_manual_entry_at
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
  revoked_at: Date | null; credential_id: string | null; last_collected_at: Date | null; last_manual_entry_at: Date | null;
}, role: ActorAccess["role"]): AccountHealth {
  const loginPending = row.credential_id !== null && !row.revoked_at && row.capability_version === X_LOGIN_PENDING;
  const credentialHealth = row.connection_status === "REAUTH_REQUIRED" && !loginPending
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
    loginPending,
    allowedActions: actionsFor(role),
    lastCollectedAt: row.last_collected_at ? row.last_collected_at.toISOString() : null,
    lastManualEntryAt: row.last_manual_entry_at ? row.last_manual_entry_at.toISOString() : null,
  };
}

/**
 * Re-encrypt stored credentials (operator command: `pnpm --filter @ca/worker credentials:reencrypt`) that use a legacy envelope or a non-active key, so old keys can be retired.
 * Plaintext and credential versions are unchanged. Rows that cannot be opened are left untouched and counted.
 * Revoked rows are included so no stored ciphertext depends on a retired key.
 */
export async function reencryptCredentials(
  pool: pg.Pool,
  input: { keyring: CredentialKeyring; workerId: string; batchSize?: number },
): Promise<{ reencrypted: number; failed: number; remaining: number }> {
  if (!input.workerId) throw new ContractError("UNAUTHENTICATED");
  const batchSize = Math.min(Math.max(input.batchSize ?? 100, 1), 1000);
  let reencrypted = 0;
  let failed = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const batch = await withTransaction(pool, async (client) => {
      const rows = await client.query<{
        id: string; scope_id: string; account_id: string; platform: string; credential_version: number;
        access_ciphertext: Buffer; refresh_ciphertext: Buffer | null; encryption_key_version: string; envelope_version: number;
      }>(
        `SELECT credentials.id, credentials.scope_id, credentials.account_id, scope_accounts.platform, credentials.credential_version,
                credentials.access_ciphertext, credentials.refresh_ciphertext, credentials.encryption_key_version, credentials.envelope_version
         FROM credentials
         JOIN scope_accounts ON scope_accounts.id = credentials.account_id AND scope_accounts.scope_id = credentials.scope_id
         WHERE credentials.id > $1 AND (credentials.envelope_version <> $2 OR credentials.encryption_key_version <> $3)
         ORDER BY credentials.id
         LIMIT $4
         FOR UPDATE OF credentials SKIP LOCKED`,
        [after, CREDENTIAL_ENVELOPE_VERSION, input.keyring.activeKeyId, batchSize],
      );
      for (const row of rows.rows) {
        const bound = { scopeId: row.scope_id, accountId: row.account_id, credentialId: row.id, provider: row.platform, credentialVersion: row.credential_version };
        const stored = { envelopeVersion: row.envelope_version, keyId: row.encryption_key_version };
        let access: string;
        let refresh: string | null;
        try {
          access = openCredential(input.keyring, { ...bound, field: "access" }, row.access_ciphertext, stored, { allowLegacy: true });
          refresh = row.refresh_ciphertext ? openCredential(input.keyring, { ...bound, field: "refresh" }, row.refresh_ciphertext, stored, { allowLegacy: true }) : null;
        } catch {
          failed += 1;
          continue;
        }
        await client.query(
          `UPDATE credentials SET access_ciphertext = $3, refresh_ciphertext = $4, encryption_key_version = $5, envelope_version = $6
           WHERE id = $1 AND scope_id = $2`,
          [
            row.id, row.scope_id,
            sealCredential(input.keyring, { ...bound, field: "access" }, access),
            refresh === null ? null : sealCredential(input.keyring, { ...bound, field: "refresh" }, refresh),
            input.keyring.activeKeyId, CREDENTIAL_ENVELOPE_VERSION,
          ],
        );
        await insertAuditEvent(client, { scopeId: row.scope_id, workerId: input.workerId, action: "credential.reencrypt", targetIds: [row.id], operationId: randomUUID() });
        reencrypted += 1;
      }
      return rows.rows;
    });
    if (batch.length === 0) break;
    after = batch.at(-1)!.id;
  }
  // Rows skipped while a refresh held them, written by an older process, or unreadable stay counted here.
  // A retired key may be removed only when this is 0.
  const left = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM credentials WHERE envelope_version <> $1 OR encryption_key_version <> $2",
    [CREDENTIAL_ENVELOPE_VERSION, input.keyring.activeKeyId],
  );
  return { reencrypted, failed, remaining: left.rows[0]!.count };
}
