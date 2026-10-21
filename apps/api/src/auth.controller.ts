import { createHash, randomUUID } from "node:crypto";
import { Controller, Get, Post, Query, Req, Res, UnauthorizedException } from "@nestjs/common";
import { withTransaction } from "@ca/database";
import { loadOperatorConfig } from "@ca/config";
import {
  assertSameOrigin,
  bootstrapPersonalScope,
  rotateSession,
  credentialKeyring,
  exchangeAuthorizationCode,
  googleAuthorizationUrl,
  randomToken,
  readSession,
  revokeSession,
  sessionCookie,
  SESSION_COOKIE,
  sha256,
  verifyGoogleIdToken,
} from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { readCookie } from "./http-contract.js";

const LOGIN_STATE_COOKIE = "irl_login_state";

function keyringFor(config: ReturnType<typeof loadOperatorConfig>) {
  return credentialKeyring({
    activeKeyId: config.credentialEncryptionKeyId,
    activeKey: config.credentialEncryptionKey,
    previousKeys: config.credentialEncryptionPreviousKeys ?? null,
  });
}

@Controller()
export class AuthController {
  constructor(private readonly database: ApiDatabase) {}
  @Get("auth/google/start")
  async start(@Res() response: { setHeader: (name: string, value: string | string[]) => void; redirect: (url: string) => void }, @Query("returnTo") returnTo?: string): Promise<void> {
    const config = loadOperatorConfig();
    const state = randomToken();
    const nonce = randomToken();
    const verifier = randomToken();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const database = this.database.getPool();
    await database.query(
      `INSERT INTO login_attempts (id, state_hash, nonce_hash, code_verifier_ciphertext, return_path_ciphertext, expires_at)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp() + interval '10 minutes')`,
      [randomUUID(), sha256(state), sha256(nonce), keyringFor(config).sealAttemptSecret(verifier), safeReturnPath(returnTo) ? keyringFor(config).sealAttemptSecret(returnTo!) : null],
    );
    const redirectUri = `${config.appBaseUrl}/api/v1/auth/google/callback`;
    const url = googleAuthorizationUrl({
      clientId: config.googleClientId,
      redirectUri,
      state,
      nonce,
      codeChallenge: challenge,
      ...(config.googleAllowedHostedDomains.includes("*") ? {} : { hostedDomainHint: config.googleAllowedHostedDomains[0] }),
    });
    response.setHeader("Set-Cookie", `${LOGIN_STATE_COOKIE}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${new URL(config.appBaseUrl).protocol === "https:" ? "; Secure" : ""}`);
    response.redirect(url);
  }

  @Get("auth/google/callback")
  async callback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Req() request: { headers: { cookie?: string } },
    @Res() response: { setHeader: (name: string, value: string | string[]) => void; redirect: (url: string) => void },
  ): Promise<void> {
    const config = loadOperatorConfig();
    const cookieState = readCookie(request.headers.cookie, LOGIN_STATE_COOKIE);
    if (typeof code !== "string" || !code || typeof state !== "string" || !state || !cookieState || cookieState !== state) {
      response.redirect(`${config.appBaseUrl}/login/error?reason=state`);
      return;
    }
    const database = this.database.getPool();
    const client = await database.connect();
    let nonceHash = "";
    let verifier = "";
    let returnPath: string | undefined;
    try {
      await client.query("BEGIN");
      const attempt = await client.query<{ nonce_hash: string; code_verifier_ciphertext: Buffer; return_path_ciphertext: Buffer | null; expires_at: Date; consumed_at: Date | null }>(
        "SELECT nonce_hash, code_verifier_ciphertext, return_path_ciphertext, expires_at, consumed_at FROM login_attempts WHERE state_hash = $1 FOR UPDATE",
        [sha256(state)],
      );
      const row = attempt.rows[0];
      if (!row || row.consumed_at || row.expires_at.getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        response.redirect(`${config.appBaseUrl}/login/error?reason=state`);
        return;
      }
      nonceHash = row.nonce_hash;
      // Attempts opened before a key rotation still complete under the previous key.
      const keyring = keyringFor(config);
      verifier = keyring.openAttemptSecret(row.code_verifier_ciphertext);
      returnPath = row.return_path_ciphertext ? safeReturnPath(keyring.openAttemptSecret(row.return_path_ciphertext)) : undefined;
      await client.query("UPDATE login_attempts SET consumed_at = clock_timestamp() WHERE state_hash = $1", [sha256(state)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    try {
      const idToken = await exchangeAuthorizationCode({
        code,
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
        redirectUri: `${config.appBaseUrl}/api/v1/auth/google/callback`,
        codeVerifier: verifier,
      });
      const identity = await verifyGoogleIdToken({
        idToken,
        audience: config.googleClientId,
        allowedHostedDomains: config.googleAllowedHostedDomains,
        expectedNonceHash: nonceHash,
      });
      const personal = await bootstrapPersonalScope(database, identity);
      const session = await rotateSession(database, { userId: personal.userId, authenticationDomain: identity.hostedDomain, previousToken: readCookie(request.headers.cookie, SESSION_COOKIE) });
      response.setHeader("Set-Cookie", [
        sessionCookie(session.token, new URL(config.appBaseUrl).protocol === "https:"),
        `${LOGIN_STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
      ]);
      response.redirect(`${config.appBaseUrl}${returnPath ?? "/personal"}`);
    } catch (error) {
      const reason = error instanceof Error && error.message.includes("hosted domain") ? "domain" : "unavailable";
      response.redirect(`${config.appBaseUrl}/login/error?reason=${reason}`);
    }
  }

  @Post("auth/logout")
  async logout(
    @Req() request: { headers: { cookie?: string }; header: (name: string) => string | undefined },
    @Res() response: { setHeader: (name: string, value: string) => void; status: (code: number) => { json: (body: unknown) => void; end: () => void } },
  ): Promise<void> {
    const config = loadOperatorConfig();
    try {
      assertSameOrigin(request.header("origin"), config.appBaseUrl);
    } catch {
      response.status(403).json({ code: "FORBIDDEN_SCOPE" });
      return;
    }
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token) {
      throw new UnauthorizedException();
    }
    const database = this.database.getPool();
    const client = await database.connect();
    try {
      const revoked = await revokeSession(client, token);
      if (!revoked) {
        throw new UnauthorizedException();
      }
    } finally {
      client.release();
    }
    response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    response.status(204).end();
  }

  @Get("me")
  async me(@Req() request: { headers: { cookie?: string } }): Promise<{ userId: string; email: string; personalScopeId: string }> {
    const config = loadOperatorConfig();
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token) {
      throw new UnauthorizedException();
    }
    const database = this.database.getPool();
    return withTransaction(database, async (client) => {
      const session = await readSession(client, token, new Date(), config.googleAllowedHostedDomains);
      if (!session) {
        throw new UnauthorizedException();
      }
      const profile = await client.query<{ email: string; personal_scope_id: string }>(
        `SELECT users.email, scopes.id AS personal_scope_id
         FROM users JOIN scopes ON scopes.personal_owner_user_id = users.id
         WHERE users.id = $1 AND scopes.kind = 'PERSONAL' AND scopes.lifecycle = 'ACTIVE'`,
        [session.userId],
      );
      const row = profile.rows[0];
      if (!row) {
        throw new UnauthorizedException();
      }
      return { userId: session.userId, email: row.email, personalScopeId: row.personal_scope_id };
    });
  }
}

function safeReturnPath(value: unknown): string | undefined {
  return typeof value === "string" && /^\/invites\/[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
