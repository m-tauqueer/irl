import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { X_OWN_READS, type CollectorSession } from "@ca/domain";
import { claimRefreshLease, commitRefresh, openStoredSecret } from "./credentials.js";
import type { CredentialKeyring } from "./crypto.js";
import { refreshXToken } from "./x-oauth.js";

/** An access token this close to its end is replaced first. */
const REFRESH_AHEAD_MS = 5 * 60 * 1000;

export interface XSessionOptions {
  pool: pg.Pool;
  keyring: CredentialKeyring;
  clientId: string;
  clientSecret: string;
  workerId: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  /** Repeats a database write whose loss would lose a single-use token. */
  persist?: <T>(work: () => Promise<T>) => Promise<T>;
}

export interface SessionTarget { scopeId: string; accountId: string; generation: number }

interface OpenLogin { credentialId: string; version: number; expiresAt: Date | null; session: CollectorSession }

/** The login of one verified, active account at one generation. The profile id comes from the verified profile, never from a caller. */
async function openLogin(options: XSessionOptions, target: SessionTarget): Promise<OpenLogin> {
  const rows = await withTransaction(options.pool, (client) => client.query<{
    id: string; access_ciphertext: Buffer; credential_version: number; encryption_key_version: string; envelope_version: number; expires_at: Date | null;
    external_account_id: string; eligible_posts_since: Date;
  }>(
    `SELECT credentials.id, access_ciphertext, credential_version, encryption_key_version, envelope_version, credentials.expires_at,
            social_profiles.external_account_id, scope_accounts.eligible_posts_since
     FROM scope_accounts
     JOIN social_profiles ON social_profiles.id = scope_accounts.social_profile_id AND social_profiles.platform = 'x'
     JOIN collector_bindings ON collector_bindings.account_id = scope_accounts.id AND collector_bindings.scope_id = scope_accounts.scope_id
       AND collector_bindings.source_kind = 'OFFICIAL_API' AND collector_bindings.superseded_at IS NULL AND collector_bindings.capability_version = $4
     JOIN credentials ON credentials.binding_id = collector_bindings.id AND credentials.scope_id = scope_accounts.scope_id AND credentials.revoked_at IS NULL
     WHERE scope_accounts.id = $1 AND scope_accounts.scope_id = $2 AND scope_accounts.generation = $3
       AND scope_accounts.identity_status = 'VERIFIED' AND scope_accounts.connection_status = 'ACTIVE'`,
    [target.accountId, target.scopeId, target.generation, X_OWN_READS],
  ));
  const row = rows.rows[0];
  if (!row || rows.rowCount !== 1) throw new ContractError("REAUTH_REQUIRED");
  const accessToken = openStoredSecret(options.keyring, { scopeId: target.scopeId, accountId: target.accountId, credentialId: row.id, provider: "x", credentialVersion: row.credential_version, field: "access" },
    row.access_ciphertext, { envelopeVersion: row.envelope_version, keyId: row.encryption_key_version });
  return { credentialId: row.id, version: row.credential_version, expiresAt: row.expires_at, session: { accessToken, externalAccountId: row.external_account_id, since: row.eligible_posts_since } };
}

/**
 * Opens an account's login for one admitted call, refreshing it once under the lease when it is about to end or its end
 * is unknown. The worker calls this after admission and before the call is marked as sent, so an exhausted or missing
 * allowance also means no token request.
 */
export async function openXSession(options: XSessionOptions, target: SessionTarget): Promise<CollectorSession> {
  const now = (options.now ?? (() => new Date()))();
  const persist = options.persist ?? ((work) => work());
  const login = await openLogin(options, target);
  if (login.expiresAt && login.expiresAt.getTime() - now.getTime() > REFRESH_AHEAD_MS) return login.session;
  const { pool, keyring, workerId } = options;
  const lease = await claimRefreshLease(pool, { credentialId: login.credentialId, scopeId: target.scopeId, workerId, keyring, now });
  const { outcome, ...tokens } = await refreshXToken({ clientId: options.clientId, clientSecret: options.clientSecret, refreshToken: lease.refreshToken }, options.fetchImpl);
  await persist(() => commitRefresh(pool, {
    credentialId: lease.credentialId, scopeId: target.scopeId, workerId, leaseEpoch: lease.leaseEpoch, credentialVersion: lease.credentialVersion, accountGeneration: lease.accountGeneration, keyring, outcome, ...tokens,
  }));
  if (outcome === "DEFERRED") throw new ContractError("SERVICE_UNAVAILABLE");
  if (outcome !== "SUCCEEDED") throw new ContractError("REAUTH_REQUIRED");
  // Read back: only what was really stored for this generation is used.
  const renewed = await openLogin(options, target);
  if (renewed.version <= login.version) throw new ContractError("CONFLICT");
  return renewed.session;
}
