import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { X_ADAPTER_VERSION, X_LOGIN_PENDING, notConnected, readBounded } from "@ca/domain";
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
): Promise<XTokens> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: input.clientId,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });
  const answer = await askForToken({ ...input, body }, fetchImpl);
  if (!answer) throw new ContractError("REAUTH_REQUIRED");
  return answer;
}

export interface XTokens { accessToken: string; refreshToken: string | null; expiresAt: Date | null }

/** One request to the token address. Null when X refused it or answered without a usable token. Bodies stay here. */
async function askForToken(input: { clientId: string; clientSecret: string; body: URLSearchParams }, fetchImpl: typeof fetch): Promise<XTokens | null> {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: input.body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new TokenRefused(response.status);
  const text = await readBounded(response);
  let payload: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown };
  try { payload = JSON.parse(text ?? "") as typeof payload; } catch { return null; }
  const token = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
  if (!payload || !token(payload.access_token)) return null;
  // When X names the granted permissions, both read permissions must be among them.
  if (typeof payload.scope === "string" && !["tweet.read", "users.read"].every((name) => (payload.scope as string).split(" ").includes(name))) return null;
  const seconds = payload.expires_in;
  return {
    accessToken: payload.access_token,
    refreshToken: token(payload.refresh_token) ? payload.refresh_token : null,
    expiresAt: typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 && seconds < 366 * 86_400 ? new Date(Date.now() + seconds * 1000) : null,
  };
}

/** X answered the token request with an error status. A ContractError, so nothing about the answer is shown. */
class TokenRefused extends ContractError {
  readonly status: number;
  constructor(status: number) {
    super("REAUTH_REQUIRED");
    this.status = status;
  }
}

export type XRefreshResult =
  | { outcome: "SUCCEEDED"; accessToken: string; refreshToken: string; expiresAt: Date | null }
  /** REJECTED: X refused the token. DEFERRED: it was not used, so it can be used later. UNCERTAIN: it may be used up. */
  | { outcome: "REJECTED" | "DEFERRED" | "UNCERTAIN" };

/**
 * One refresh with a single-use token. It never throws and never repeats: X replaces the refresh token on every use,
 * so after a lost answer only connecting again is safe.
 */
export async function refreshXToken(input: { clientId: string; clientSecret: string; refreshToken: string }, fetchImpl: typeof fetch = fetch): Promise<XRefreshResult> {
  try {
    const answer = await askForToken({ ...input, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: input.refreshToken }) }, fetchImpl);
    return answer?.refreshToken ? { outcome: "SUCCEEDED", accessToken: answer.accessToken, refreshToken: answer.refreshToken, expiresAt: answer.expiresAt } : { outcome: "UNCERTAIN" };
  } catch (error) {
    if (error instanceof TokenRefused) return { outcome: error.status === 429 ? "DEFERRED" : error.status >= 400 && error.status < 500 ? "REJECTED" : "UNCERTAIN" };
    return { outcome: notConnected(error) ? "DEFERRED" : "UNCERTAIN" };
  }
}

/**
 * A login goes on a handwritten row, or back on a verified account that lost its connection. Either way it is only
 * saved: the account stays as it is until X has said whose login it is (verifySavedLogin).
 */
function canReceiveLogin(account: { identity_status: string; connection_status: string }): boolean {
  return account.identity_status === "UNVERIFIED" ? account.connection_status === "MANUAL_ONLY" : account.connection_status === "DISCONNECTED" || account.connection_status === "REAUTH_REQUIRED";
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
    if (!target || target.platform !== "x" || !canReceiveLogin(target)) throw new ContractError("CONFLICT");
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
    const account = await client.query<{ identity_status: string; connection_status: string }>(
      "SELECT identity_status, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 AND platform = 'x' AND generation = $3 FOR UPDATE",
      [loaded.accountId, loaded.scopeId, loaded.generation],
    );
    if (!account.rows[0] || !canReceiveLogin(account.rows[0])) throw new ContractError("CONFLICT");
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
       VALUES ($1, $2, $3, 'OFFICIAL_API', $4, $5, 'ACTIVE')`,
      [bindingId, loaded.scopeId, loaded.accountId, X_ADAPTER_VERSION, X_LOGIN_PENDING],
    );
    const credentialId = randomUUID();
    const bound = { scopeId: loaded.scopeId, accountId: loaded.accountId, credentialId, provider: "x", credentialVersion: 1 };
    await client.query(
      `INSERT INTO credentials (id, scope_id, account_id, binding_id, access_ciphertext, refresh_ciphertext, encryption_key_version, envelope_version, credential_version, granted_by_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $10)`,
      [
        credentialId, loaded.scopeId, loaded.accountId, bindingId,
        sealCredential(input.keyring, { ...bound, field: "access" }, tokens.accessToken),
        tokens.refreshToken ? sealCredential(input.keyring, { ...bound, field: "refresh" }, tokens.refreshToken) : null,
        input.keyring.activeKeyId, CREDENTIAL_ENVELOPE_VERSION, input.actorUserId, tokens.expiresAt,
      ],
    );
    await insertAuditEvent(client, { scopeId: loaded.scopeId, actorUserId: input.actorUserId, action: "x.login_saved", targetIds: [loaded.accountId], operationId: randomUUID() });
    return { accountId: loaded.accountId, scopeId: loaded.scopeId, returnPath: loaded.returnPath };
  });
}
