import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { VerifiedGoogleIdentity } from "./google.js";

export interface PersonalBootstrap {
  userId: string;
  personalScopeId: string;
}

export async function bootstrapPersonalScope(pool: pg.Pool, identity: VerifiedGoogleIdentity): Promise<PersonalBootstrap> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Both issuer spellings identify the same Google principal. Serialize alias
    // reconciliation with first login; never merge two existing user records.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`google:${identity.subject}`]);
    const aliases = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE google_subject = $1 AND google_issuer IN ('https://accounts.google.com', 'accounts.google.com')",
      [identity.subject],
    );
    if (aliases.rows.length > 1) throw new Error("identity reconciliation required");
    await client.query("UPDATE users SET google_issuer = 'https://accounts.google.com' WHERE google_subject = $1 AND google_issuer = 'accounts.google.com'", [identity.subject]);
    const user = await client.query<{ id: string; status: string }>(
      `INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain, last_login_at)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp())
       ON CONFLICT (google_issuer, google_subject)
       DO UPDATE SET email = EXCLUDED.email, hosted_domain = EXCLUDED.hosted_domain, last_login_at = clock_timestamp()
       RETURNING id, status`,
      [randomUUID(), "https://accounts.google.com", identity.subject, identity.email, identity.hostedDomain],
    );
    const userId = user.rows[0]?.id;
    if (!userId || user.rows[0]?.status !== "ACTIVE") {
      throw new Error("user bootstrap failed");
    }
    await client.query(
      `INSERT INTO scopes (id, kind, personal_owner_user_id, lifecycle)
       VALUES ($1, 'PERSONAL', $2, 'ACTIVE')
       ON CONFLICT (personal_owner_user_id) DO NOTHING`,
      [randomUUID(), userId],
    );
    const scope = await client.query<{ id: string }>(
      "SELECT id FROM scopes WHERE personal_owner_user_id = $1 AND kind = 'PERSONAL' AND lifecycle = 'ACTIVE'",
      [userId],
    );
    const personalScopeId = scope.rows[0]?.id;
    if (!personalScopeId) {
      throw new Error("personal scope bootstrap failed");
    }
    await client.query("COMMIT");
    return { userId, personalScopeId };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
