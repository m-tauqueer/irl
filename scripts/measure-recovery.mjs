// Times a backup, a restore and an erasure on a larger invented database: two workspaces with 150,000 readings each.
// Usage: pnpm build && node scripts/measure-recovery.mjs   (about a minute; drops and recreates irl_measure_recovery*)
// Needs TEST_ADMIN_DATABASE_URL: a superuser on a disposable PostgreSQL. No .env file is read.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beginErasure, createWorkspace, eraseScope } from "../packages/identity/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const pg = createRequire(join(root, "apps/api/package.json"))("pg");
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const SOURCE = "irl_measure_recovery", TARGET = "irl_measure_recovery_target";
const at = (name) => { const url = new URL(adminUrl); url.pathname = `/${name}`; return url; };
const admin = async (...statements) => { const client = new pg.Client({ connectionString: adminUrl }); await client.connect(); try { for (const statement of statements) await client.query(statement); } finally { await client.end(); } };
const drop = (name) => `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`;
const directory = mkdtempSync(join(tmpdir(), "irl-measure-"));
const timed = async (name, work) => { const started = performance.now(); const result = await work(); console.log(`${name}: ${((performance.now() - started) / 1000).toFixed(1)} s`); return result; };
await admin(drop(SOURCE), drop(TARGET), `CREATE DATABASE "${SOURCE}"`, `CREATE DATABASE "${TARGET}"`);
execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: at(SOURCE).toString() }, stdio: "pipe" });
const pool = new pg.Pool({ connectionString: at(SOURCE).toString(), max: 3 });
try {
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2025-01-01T00:00:00Z')");
  const owner = randomUUID(), session = randomUUID(), scopes = [];
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'measure', 'measure@example.com', 'example.com')", [owner]);
  await timed("(seeding)", async () => {
    for (const name of ["One", "Two"]) {
      const { scopeId } = await createWorkspace(pool, { ownerUserId: owner, name });
      scopes.push(scopeId);
      await pool.query(
        `WITH account AS (INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) SELECT gen_random_uuid(), $1, 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2025-01-01' FROM generate_series(1, 10) RETURNING id),
         binding AS (INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) SELECT gen_random_uuid(), $1, id, 'MANUAL', 'm', 'm', 'ACTIVE' FROM account RETURNING id, account_id),
         run AS (INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state) SELECT gen_random_uuid(), $1, id, 'MANUAL', id || '-' || n, 1, 'SUCCEEDED' FROM account, generate_series(0, 299) n RETURNING id, account_id, idempotency_key),
         post AS (INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source) SELECT gen_random_uuid(), $1, id, 'p' || n, '2025-06-01'::timestamptz + n * interval '6 hours', now(), 'MANUAL' FROM account, generate_series(0, 299) n RETURNING id, account_id, manual_dedup_key, published_at)
         INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
         SELECT gen_random_uuid(), $1, post.account_id, post.id, binding.id, run.id, gen_random_uuid()::text, published_at + n * interval '2 hours', published_at + n * interval '2 hours', 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'm', 'observation-manual-stub-v1', 'EXACT', jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', n::text)), n
         FROM post JOIN binding ON binding.account_id = post.account_id JOIN run ON run.account_id = post.account_id AND run.idempotency_key = post.account_id || '-' || substr(post.manual_dedup_key, 2), generate_series(1, 50) n`, [scopeId]);
    }
    await pool.query("ANALYZE");
  });
  const url = new URL(adminUrl);
  writeFileSync(join(directory, "passphrase"), `${"m".repeat(44)}\n`, { mode: 0o600 });
  const env = (database) => ({ PATH: process.env.PATH, HOME: directory, PGHOST: url.hostname, PGPORT: url.port || "5432", PGUSER: url.username, PGPASSWORD: url.password, PGDATABASE: database, BACKUP_PASSPHRASE_FILE: join(directory, "passphrase") });
  const out = join(directory, "out");
  process.stdout.write(execFileSync(join(root, "scripts/backup.sh"), [out], { env: env(SOURCE) }));
  await timed("erase one workspace (150,000 readings)", async () => {
    const { confirmation, phrase } = await beginErasure(pool, { actorUserId: owner, sessionId: session, scopeId: scopes[0] });
    await eraseScope(pool, { actorUserId: owner, sessionId: session, scopeId: scopes[0], confirmation, phrase });
  });
  writeFileSync(join(directory, "list"), execFileSync(join(root, "scripts/erasures.sh"), { env: env(SOURCE) }));
  const dump = join(out, readdirSync(out).find((name) => name.endsWith(".gpg")));
  process.stdout.write(execFileSync(join(root, "scripts/restore.sh"), [dump, "--erasures", join(directory, "list")], { env: env(TARGET) }));
} finally {
  await pool.end();
  await admin(drop(SOURCE), drop(TARGET));
  rmSync(directory, { recursive: true, force: true });
}
