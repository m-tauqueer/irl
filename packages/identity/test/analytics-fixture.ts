import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createWorkspace } from "../src/index.js";

// Shared PostgreSQL fixtures for analytics tests. Rows are written directly with explicit
// observed/collected instants so each expected value can be calculated by hand.

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";

export async function freshDatabase(name: string): Promise<{ pool: pg.Pool; url: string }> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00.000Z')");
  return { pool, url: url.toString() };
}

export async function user(pool: pg.Pool, label: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, label, `${label}@example.com`]);
  return id;
}

export async function workspace(pool: pg.Pool, ownerUserId: string, name: string): Promise<string> {
  return (await createWorkspace(pool, { ownerUserId, name })).scopeId;
}

export async function addMember(pool: pg.Pool, scopeId: string, userId: string, role: "MEMBER" | "ADMIN" = "MEMBER"): Promise<void> {
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [scopeId, userId, role]);
}

export type Source = "OFFICIAL" | "MANUAL" | "IMPORT";
const SOURCE: Record<Source, { kind: string; trust: string; version: string }> = {
  OFFICIAL: { kind: "OFFICIAL_API", trust: "API_VERIFIED", version: "official" },
  MANUAL: { kind: "MANUAL", trust: "SELF_REPORTED", version: "manual" },
  IMPORT: { kind: "IMPORT", trust: "SELF_REPORTED", version: "irl-import-csv-v1" },
};

export interface FixtureAccount {
  id: string;
  scopeId: string;
  bindings: Record<Source, string>;
  run: string;
}

export async function account(pool: pg.Pool, scopeId: string, platform = "x", handle = "fixture"): Promise<FixtureAccount> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since, created_at) VALUES ($1, $2, $3, $4, 'UNVERIFIED', 'MANUAL_ONLY', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
    [id, scopeId, platform, handle],
  );
  const bindings = {} as Record<Source, string>;
  for (const source of ["OFFICIAL", "MANUAL", "IMPORT"] as const) {
    bindings[source] = randomUUID();
    await pool.query(
      "INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, $4, 'fixture-1', 'fixture-1', 'ACTIVE')",
      [bindings[source], scopeId, id, SOURCE[source].kind],
    );
  }
  const run = randomUUID();
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'SCHEDULED', $4, 1, 'SUCCEEDED', '2026-01-01T00:00:00.000Z')", [run, scopeId, id, `fixture-${run}`]);
  return { id, scopeId, bindings, run };
}

export async function post(pool: pg.Pool, owner: FixtureAccount, publishedAt: Date | null, extra: { kind?: string; discoveredAt?: Date; deleted?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, content_metadata, metadata_source, deletion_state) VALUES ($1, $2, $3, $8, $4, $5, $6::jsonb, 'MANUAL', $7)",
    [id, owner.scopeId, owner.id, publishedAt, extra.discoveredAt ?? publishedAt ?? new Date("2026-01-01T00:00:00.000Z"), JSON.stringify(extra.kind ? { postKind: extra.kind } : {}), extra.deleted ? "DELETED" : "ACTIVE", `fixture-${id}`],
  );
  return id;
}

/** A metric value: exact count string, `{ approx: "1.2K" }`, or `{ missing: "NOT_RETURNED" }`. */
export type FixtureMetric = string | { approx: string } | { missing: string };

export async function snapshot(
  pool: pg.Pool,
  owner: FixtureAccount,
  postId: string,
  observedAt: Date,
  metrics: Partial<Record<"impressions" | "likes" | "replies" | "reposts", FixtureMetric>>,
  extra: { source?: Source; collectedAt?: Date; supersedes?: string; id?: string } = {},
): Promise<string> {
  const id = extra.id ?? randomUUID();
  const source = SOURCE[extra.source ?? "OFFICIAL"];
  const metadata: Record<string, unknown> = {};
  const columns: Record<string, string | null> = { impressions: null, likes: null, replies: null, reposts: null };
  let approximate = false;
  for (const [name, value] of Object.entries(metrics)) {
    if (typeof value === "string") {
      metadata[name] = { availability: "PRESENT", quality: "EXACT", value };
      columns[name] = value;
    } else if (value && "approx" in value) {
      metadata[name] = { availability: "PRESENT", quality: "APPROXIMATE", display: value.approx };
      approximate = true;
    } else if (value) {
      metadata[name] = { availability: value.missing, quality: "EXACT" };
    }
  }
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, impressions, likes, replies, reposts)
     VALUES ($1, $2, $3, $4, $5, $6, $19, $7, $8, 'LIFETIME', $9, $10, $11, 'observation-manual-stub-v1', $12, $13::jsonb, $14, $15, $16, $17, $18)`,
    [id, owner.scopeId, owner.id, postId, owner.bindings[extra.source ?? "OFFICIAL"], owner.run, observedAt, extra.collectedAt ?? observedAt, source.kind, source.trust, source.version,
      approximate ? "APPROXIMATE" : "EXACT", JSON.stringify(metadata), extra.supersedes ?? null, columns.impressions, columns.likes, columns.replies, columns.reposts, `fixture-${id}`],
  );
  return id;
}

export async function followers(pool: pg.Pool, owner: FixtureAccount, observedAt: Date, value: FixtureMetric, extra: { collectedAt?: Date; source?: Source; key?: string } = {}): Promise<string> {
  const id = randomUUID();
  const source = SOURCE[extra.source ?? "OFFICIAL"];
  const exact = typeof value === "string";
  const metadata = exact ? { followers: { availability: "PRESENT", quality: "EXACT", value } } : "approx" in value ? { followers: { availability: "PRESENT", quality: "APPROXIMATE", display: value.approx } } : { followers: { availability: value.missing, quality: "EXACT" } };
  await pool.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'POINT_IN_TIME', $9, $10, $11, 'observation-manual-stub-v1', $12, $13::jsonb, $14)`,
    [id, owner.scopeId, owner.id, owner.bindings[extra.source ?? "OFFICIAL"], owner.run, extra.key ?? id, observedAt, extra.collectedAt ?? observedAt, source.kind, source.trust, source.version,
      exact || "missing" in value ? "EXACT" : "APPROXIMATE", JSON.stringify(metadata), exact ? value : null],
  );
  return id;
}

export const HOUR = 60 * 60 * 1000;
export function plus(base: Date, hours: number): Date {
  return new Date(base.getTime() + hours * HOUR);
}
