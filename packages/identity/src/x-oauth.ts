import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { CREDENTIAL_ENVELOPE_VERSION, sealCredential, sha256, type CredentialKeyring } from "./crypto.js";
import { authorize } from "./access.js";
import { assertOutboundAllowed } from "./outbound.js";

const TOKEN_URL = "https://api.x.com/2/oauth2/token";

export function xAuthorizationUrl(input: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const url = new URL("https://x.com/i/oauth2/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", "tweet.read users.read offline.access");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeXCode(
  input: { clientId: string; clientSecret: string; code: string; codeVerifier: string; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; refreshToken: string | null }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: input.clientId,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new ContractError("REAUTH_REQUIRED");
  const payload = await response.json() as { access_token?: unknown; refresh_token?: unknown };
  if (typeof payload.access_token !== "string" || !payload.access_token) throw new ContractError("REAUTH_REQUIRED");
  return { accessToken: payload.access_token, refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null };
}

export async function saveXLogin(
  pool: pg.Pool,
  input: {
    state: string;
    code: string;
    actorUserId: string;
    sessionId: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    keyring: CredentialKeyring;
    fetchImpl?: typeof fetch;
  },
): Promise<{ accountId: string; scopeId: string; returnPath: string }> {
  const loaded = await withTransaction(pool, async (client) => {
    const attempt = await client.query<{
      id: string; actor_user_id: string; session_id: string; scope_id: string; provider: string;
      intended_account_id: string | null; pkce_verifier_ciphertext: Buffer | null; return_path: string; expires_at: Date; consumed_at: Date | null;
    }>(
      `SELECT id, actor_user_id, session_id, scope_id, provider, intended_account_id, pkce_verifier_ciphertext, return_path, expires_at, consumed_at
       FROM oauth_attempts WHERE state_hash = $1`,
      [sha256(input.state)],
    );
    const row = attempt.rows[0];
    if (!row || row.consumed_at || row.expires_at.getTime() <= Date.now() || !row.pkce_verifier_ciphertext || !row.intended_account_id) throw new ContractError("CONFLICT");
    if (row.actor_user_id !== input.actorUserId || row.session_id !== input.sessionId || row.provider !== "x") throw new ContractError("FORBIDDEN_SCOPE");
    await authorize(client, input.actorUserId, row.scope_id, "manage_connector");
    await assertOutboundAllowed(client);
    const account = await client.query<{ identity_status: string; connection_status: string; platform: string; generation: number }>(
      "SELECT identity_status, connection_status, platform, generation FROM scope_accounts WHERE id = $1 AND scope_id = $2",
      [row.intended_account_id, row.scope_id],
    );
    const target = account.rows[0];
    if (!target || target.platform !== "x" || target.identity_status !== "UNVERIFIED" || target.connection_status !== "MANUAL_ONLY") throw new ContractError("CONFLICT");
    const consumed = await client.query("UPDATE oauth_attempts SET consumed_at = clock_timestamp() WHERE id = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()", [row.id]);
    if (consumed.rowCount !== 1) throw new ContractError("CONFLICT");
    return { generation: target.generation, scopeId: row.scope_id, accountId: row.intended_account_id, returnPath: row.return_path, verifier: input.keyring.openAttemptSecret(row.pkce_verifier_ciphertext) };
  });
  const tokens = await exchangeXCode({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    code: input.code,
    codeVerifier: loaded.verifier,
    redirectUri: input.redirectUri,
  }, input.fetchImpl);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, loaded.scopeId, "manage_connector");
    const account = await client.query(
      "SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2 AND platform = 'x' AND identity_status = 'UNVERIFIED' AND connection_status = 'MANUAL_ONLY' AND generation = $3 FOR UPDATE",
      [loaded.accountId, loaded.scopeId, loaded.generation],
    );
    if (account.rowCount !== 1) throw new ContractError("CONFLICT");
    await client.query("UPDATE scope_accounts SET generation = generation + 1 WHERE id = $1 AND scope_id = $2", [loaded.accountId, loaded.scopeId]);
    await client.query("UPDATE credentials SET revoked_at = clock_timestamp(), refresh_lease_owner = NULL, refresh_lease_until = NULL WHERE account_id = $1 AND scope_id = $2 AND revoked_at IS NULL", [loaded.accountId, loaded.scopeId]);
    await client.query(
      `UPDATE collector_bindings SET status = 'SUPERSEDED', superseded_at = clock_timestamp()
       WHERE account_id = $1 AND scope_id = $2 AND superseded_at IS NULL`,
      [loaded.accountId, loaded.scopeId],
    );
    const bindingId = randomUUID();
    await client.query(
      `INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
       VALUES ($1, $2, $3, 'OFFICIAL_API', 'x-oauth-pkce-v1', 'x-login-pending-v1', 'ACTIVE')`,
      [bindingId, loaded.scopeId, loaded.accountId],
    );
    const credentialId = randomUUID();
    const bound = { scopeId: loaded.scopeId, accountId: loaded.accountId, credentialId, provider: "x", credentialVersion: 1 };
    await client.query(
      `INSERT INTO credentials (id, scope_id, account_id, binding_id, access_ciphertext, refresh_ciphertext, encryption_key_version, envelope_version, credential_version, granted_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9)`,
      [
        credentialId, loaded.scopeId, loaded.accountId, bindingId,
        sealCredential(input.keyring, { ...bound, field: "access" }, tokens.accessToken),
        tokens.refreshToken ? sealCredential(input.keyring, { ...bound, field: "refresh" }, tokens.refreshToken) : null,
        input.keyring.activeKeyId, CREDENTIAL_ENVELOPE_VERSION, input.actorUserId,
      ],
    );
    await insertAuditEvent(client, { scopeId: loaded.scopeId, actorUserId: input.actorUserId, action: "x.login_saved", targetIds: [loaded.accountId], operationId: randomUUID() });
    return { accountId: loaded.accountId, scopeId: loaded.scopeId, returnPath: loaded.returnPath };
  });
}
