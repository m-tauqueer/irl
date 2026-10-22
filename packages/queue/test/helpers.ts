import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";

export const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";

export function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Drops, recreates and migrates a named test database. */
export async function freshDatabase(name: string): Promise<{ url: string; pool: pg.Pool }> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    { env: { ...process.env, DATABASE_URL: databaseUrl(name) }, stdio: "pipe" },
  );
  const url = databaseUrl(name);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  return { url, pool };
}

export async function insertUser(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

export async function insertWorkspace(pool: pg.Pool, members: Array<{ userId: string; role: "OWNER" | "ADMIN" | "MEMBER" }>): Promise<string> {
  const scopeId = randomUUID();
  await pool.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Fixture')", [scopeId]);
  for (const member of members) await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [scopeId, member.userId, member.role]);
  return scopeId;
}

/** A verified, connected account with an official fixture binding. */
export async function insertConnectedAccount(pool: pg.Pool, scopeId: string, input: { adapterVersion?: string; capabilityVersion?: string; eligibleSince?: string } = {}): Promise<{ accountId: string; bindingId: string }> {
  const accountId = randomUUID();
  const profileId = randomUUID();
  const bindingId = randomUUID();
  await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x', $2, 'user', now())", [profileId, `ext-${accountId}`]);
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, $3, 'x', 'fixture', 'VERIFIED', 'ACTIVE', $4)",
    [accountId, scopeId, profileId, input.eligibleSince ?? "2026-10-07T00:00:00.000Z"],
  );
  await pool.query(
    "INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'OFFICIAL_API', $4, $5, 'ACTIVE')",
    [bindingId, scopeId, accountId, input.adapterVersion ?? "fixture-1", input.capabilityVersion ?? "fixture-read-complete"],
  );
  return { accountId, bindingId };
}

export async function insertLimits(pool: pg.Pool, input: { refresh?: number; units?: number; cooldown?: string; allowanceUnits?: number; pricing?: string } = {}): Promise<void> {
  await pool.query(
    `INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version)
     VALUES ($1, '[]', $2, $3, $4, 0, 0, 1)`,
    [randomUUID(), input.cooldown ?? "15 minutes", input.refresh ?? 10, input.units ?? 100],
  );
  if (input.allowanceUnits !== 0) {
    await pool.query(
      "INSERT INTO provider_allowances (id, provider, funding, total_units, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', $2, $3, 'OPERATOR')",
      [randomUUID(), input.allowanceUnits ?? 1000, input.pricing ?? "fixture-pricing-1"],
    );
  }
}

export async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 20000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("timed out");
}

export async function countRows(pool: pg.Pool, sql: string, values: unknown[] = []): Promise<number> {
  const result = await pool.query<{ count: number }>(sql, values);
  return result.rows[0]?.count ?? 0;
}
