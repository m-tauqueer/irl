import type pg from "pg";
import { randomUUID } from "node:crypto";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { openCredential, type CredentialKeyring } from "./crypto.js";

// One switch for every call to a provider or a model. A restore sets it; only the operator command clears it.
// Google sign-in is not covered: without it nobody could look at a restored installation.

export interface OutboundHold { since: Date; reason: "RESTORED" | "OPERATOR" }

export async function outboundHold(client: pg.PoolClient | pg.Pool): Promise<OutboundHold | null> {
  const row = (await client.query<{ outbound_hold_at: Date | null; outbound_hold_reason: OutboundHold["reason"] }>("SELECT outbound_hold_at, outbound_hold_reason FROM installation_config")).rows[0];
  return row?.outbound_hold_at ? { since: row.outbound_hold_at, reason: row.outbound_hold_reason } : null;
}

export async function assertOutboundAllowed(client: pg.PoolClient): Promise<void> {
  if (await outboundHold(client)) throw new ContractError("OUTBOUND_PAUSED");
}

export async function holdOutbound(pool: pg.Pool, input: { workerId: string; now?: Date }): Promise<void> {
  await withTransaction(pool, async (client) => {
    const held = await client.query("UPDATE installation_config SET outbound_hold_at = $1, outbound_hold_reason = 'OPERATOR' WHERE outbound_hold_at IS NULL", [input.now ?? new Date()]);
    if (held.rowCount === 0 && !(await outboundHold(client))) throw new ContractError("CONFLICT");
    await insertAuditEvent(client, { workerId: input.workerId, action: "outbound.hold", targetIds: [], operationId: randomUUID() });
  });
}

export interface CredentialCheck { total: number; readable: number; unreadable: string[] }

/** Opens every credential still in use with the keys of this process. Only ids and counts leave this function. */
export async function checkCredentials(client: pg.PoolClient | pg.Pool, keyring: CredentialKeyring): Promise<CredentialCheck> {
  const rows = await client.query<{ id: string; scope_id: string; account_id: string; platform: string; credential_version: number; access_ciphertext: Buffer; refresh_ciphertext: Buffer | null; encryption_key_version: string; envelope_version: number }>(
    `SELECT credentials.id, credentials.scope_id, credentials.account_id, scope_accounts.platform, credential_version, access_ciphertext, refresh_ciphertext, encryption_key_version, envelope_version
     FROM credentials JOIN scope_accounts ON scope_accounts.id = credentials.account_id AND scope_accounts.scope_id = credentials.scope_id
     WHERE credentials.revoked_at IS NULL ORDER BY credentials.id`,
  );
  const unreadable: string[] = [];
  for (const row of rows.rows) {
    const bound = { scopeId: row.scope_id, accountId: row.account_id, credentialId: row.id, provider: row.platform, credentialVersion: row.credential_version };
    const stored = { envelopeVersion: row.envelope_version, keyId: row.encryption_key_version };
    try {
      openCredential(keyring, { ...bound, field: "access" }, row.access_ciphertext, stored, { allowLegacy: true });
      if (row.refresh_ciphertext) openCredential(keyring, { ...bound, field: "refresh" }, row.refresh_ciphertext, stored, { allowLegacy: true });
    } catch { unreadable.push(row.id); }
  }
  return { total: rows.rows.length, readable: rows.rows.length - unreadable.length, unreadable };
}

/**
 * Ends the hold when every credential in use can be opened. With `forgetUnreadable` the others are revoked and their
 * accounts ask to be connected again: the choice left when a key is lost for good.
 */
export async function resumeOutbound(pool: pg.Pool, input: { keyring: CredentialKeyring; workerId: string; forgetUnreadable?: boolean }): Promise<CredentialCheck & { resumed: boolean; forgotten: number }> {
  return withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM installation_config FOR UPDATE");
    const check = await checkCredentials(client, input.keyring);
    if (check.unreadable.length > 0) {
      if (!input.forgetUnreadable) return { ...check, resumed: false, forgotten: 0 };
      const accounts = await client.query<{ account_id: string }>("SELECT account_id FROM credentials WHERE id = ANY($1::uuid[]) ORDER BY account_id", [check.unreadable]);
      const ids = accounts.rows.map((row) => row.account_id);
      // The account comes before its credential, in the order every other writer uses.
      await client.query("UPDATE scope_accounts SET generation = generation + 1, connection_status = CASE WHEN connection_status = 'ACTIVE' THEN 'REAUTH_REQUIRED'::connection_status ELSE connection_status END WHERE id = ANY($1::uuid[])", [ids]);
      await client.query("UPDATE credentials SET revoked_at = clock_timestamp(), refresh_lease_owner = NULL, refresh_lease_until = NULL WHERE id = ANY($1::uuid[])", [check.unreadable]);
    }
    await client.query("UPDATE installation_config SET outbound_hold_at = NULL, outbound_hold_reason = NULL");
    await insertAuditEvent(client, { workerId: input.workerId, action: "outbound.resume", targetIds: check.unreadable, operationId: randomUUID() });
    return { ...check, resumed: true, forgotten: check.unreadable.length };
  });
}
