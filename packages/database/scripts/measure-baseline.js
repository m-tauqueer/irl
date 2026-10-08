import { execFileSync } from "node:child_process";
import pg from "pg";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_measure";
const userId = "00000000-0000-4000-8000-000000000410";
const scopeId = "00000000-0000-4000-8000-000000000411";
const rows = 20000;

function databaseUrl(name) {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${databaseName}"`);
await admin.end();

execFileSync(
  "pnpm",
  ["--dir", "/home/tauqueer/Desktop/Work/irl", "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
  { env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) }, stdio: "inherit" },
);

const client = new pg.Client({ connectionString: databaseUrl(databaseName) });
await client.connect();
await client.query(
  "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'measure-user', 'measure@example.com', 'example.com')",
  [userId],
);
await client.query("INSERT INTO scopes (id, kind, workspace_name) VALUES ($1, 'WORKSPACE', 'Measure')", [scopeId]);
const seededAt = performance.now();
await client.query(
  `INSERT INTO audit_events (id, scope_id, action, target_ids, metadata, created_at)
   SELECT gen_random_uuid(), $1, 'seed', '[]'::jsonb, '{"operationId":"seed"}'::jsonb, clock_timestamp() - (n || ' milliseconds')::interval
   FROM generate_series(1, $2) AS n`,
  [scopeId, rows],
);
const seedMs = Math.round(performance.now() - seededAt);
const queriedAt = performance.now();
const page = await client.query(
  "SELECT id FROM audit_events WHERE scope_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50",
  [scopeId],
);
const queryMs = Math.round(performance.now() - queriedAt);
await client.end();
process.stdout.write(`rows=${rows} page=${page.rowCount} seedMs=${seedMs} queryMs=${queryMs}\n`);
