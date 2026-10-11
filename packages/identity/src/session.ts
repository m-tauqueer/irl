import { randomUUID } from "node:crypto";
import type pg from "pg";
import { withTransaction } from "@ca/database";
import { sha256, randomToken } from "./crypto.js";

export const SESSION_COOKIE = "irl_session";
export const ABSOLUTE_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const IDLE_SESSION_MS = 12 * 60 * 60 * 1000;

export interface SessionRecord {
  id: string;
  userId: string;
  authenticationDomain: string;
}

export async function createSession(
  client: pg.PoolClient,
  input: { userId: string; authenticationDomain: string; now?: Date },
): Promise<{ token: string; sessionId: string }> {
  const now = input.now ?? new Date();
  const token = randomToken();
  const sessionId = randomUUID();
  const result = await client.query(
    `INSERT INTO sessions (id, token_hash, user_id, issued_at, idle_expires_at, absolute_expires_at, authentication_domain)
     SELECT $1, $2, $3, $4, $5, $6, $7 FROM users
     WHERE id = $3 AND status = 'ACTIVE' AND hosted_domain = $7 FOR SHARE`,
    [
      sessionId,
      sha256(token),
      input.userId,
      now,
      new Date(now.getTime() + IDLE_SESSION_MS),
      new Date(now.getTime() + ABSOLUTE_SESSION_MS),
      input.authenticationDomain,
    ],
  );
  if (result.rowCount !== 1) throw new Error("session principal is inactive");
  return { token, sessionId };
}

export async function readSession(
  client: pg.PoolClient,
  token: string,
  now = new Date(),
  allowedHostedDomains?: string[],
): Promise<SessionRecord | undefined> {
  // A single conditional write prevents extending a revoked/expired session.
  const result = await client.query<{ id: string; user_id: string; authentication_domain: string }>(
    `UPDATE sessions SET idle_expires_at = LEAST($2::timestamptz + interval '12 hours', absolute_expires_at)
     FROM users
     WHERE sessions.token_hash = $1 AND users.id = sessions.user_id
       AND users.status = 'ACTIVE' AND sessions.revoked_at IS NULL
       AND sessions.idle_expires_at > $2 AND sessions.absolute_expires_at > $2
       AND sessions.authentication_domain = users.hosted_domain
       AND ($3::text[] IS NULL OR sessions.authentication_domain = ANY($3::text[]))
     RETURNING sessions.id, sessions.user_id, sessions.authentication_domain`,
    [sha256(token), now, allowedHostedDomains?.includes("*") ? null : allowedHostedDomains?.map((domain) => domain.toLowerCase()) ?? null],
  );
  const row = result.rows[0];
  return row ? { id: row.id, userId: row.user_id, authenticationDomain: row.authentication_domain } : undefined;
}

export async function revokeSession(client: pg.PoolClient, token: string): Promise<boolean> {
  const result = await client.query(
    "UPDATE sessions SET revoked_at = clock_timestamp() WHERE token_hash = $1 AND revoked_at IS NULL",
    [sha256(token)],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function rotateSession(pool: pg.Pool, input: { userId: string; authenticationDomain: string; previousToken?: string }): Promise<{ token: string; sessionId: string }> {
  return withTransaction(pool, async (client) => {
    // Lock the active principal before touching the previous session to keep
    // ordering consistent with the deactivation/revocation trigger.
    const session = await createSession(client, input);
    if (input.previousToken) await revokeSession(client, input.previousToken);
    return session;
  });
}

export function sessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ABSOLUTE_SESSION_MS / 1000}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function assertSameOrigin(origin: string | undefined, appBaseUrl: string): void {
  if (!origin || origin !== new URL(appBaseUrl).origin) {
    throw new Error("cross-site request");
  }
}
