// A short, bounded load measurement on this machine: the built API under concurrent readers, then one worker
// draining collection jobs from a fixture provider. It is a measurement, not a capacity promise.
// Usage: pnpm build && node apps/api/scripts/measure-load.mjs   (about 30 s; drops and recreates irl_measure_load)
// Needs TEST_ADMIN_DATABASE_URL: a superuser on a disposable PostgreSQL. No .env file is read.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { FIXTURE_COLLECTORS, createCollectorRegistry, fixtureCollectorRuntime } from "@ca/domain";
import { createSession, createWorkspace, sessionCookie } from "@ca/identity";
import { collectionHandlers, runSchedulerTick, startCommandWorker, startQueueSender } from "@ca/queue";

const ACCOUNTS = 100, POSTS = 30, READINGS = 20, SECONDS = 3, PORT = 3987;
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const url = new URL(adminUrl);
url.pathname = "/irl_measure_load";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const admin = async (...statements) => { const client = new pg.Client({ connectionString: adminUrl }); await client.connect(); try { for (const statement of statements) await client.query(statement); } finally { await client.end(); } };
await admin('DROP DATABASE IF EXISTS "irl_measure_load" WITH (FORCE)', 'CREATE DATABASE "irl_measure_load"');
const env = {
  PATH: process.env.PATH, NODE_ENV: "production", PORT: String(PORT), DATABASE_URL: url.toString(), APP_BASE_URL: "https://irl.example", API_BASE_URL: `http://127.0.0.1:${PORT}`, INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z",
  SESSION_SECRET: "m".repeat(32), CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"), CREDENTIAL_ENCRYPTION_KEY_ID: "measure", GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
};
execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
const pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
const quantile = (values, q) => values.length ? values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] : 0;
let api, sender, worker;
try {
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00Z')");
  const owner = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'load', 'load@example.com', 'example.com')", [owner]);
  const { scopeId } = await createWorkspace(pool, { ownerUserId: owner, name: "Load" });
  await pool.query(
    `WITH profile AS (INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) SELECT gen_random_uuid(), 'x', 'x', 'load-' || n, 'user', now() FROM generate_series(1, $2::int) n RETURNING id),
     account AS (INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, identity_status, connection_status, eligible_posts_since) SELECT gen_random_uuid(), $1, id, 'x', left(id::text, 8), 'VERIFIED', 'ACTIVE', '2026-01-01' FROM profile RETURNING id)
     INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) SELECT gen_random_uuid(), $1, id, 'OFFICIAL_API', 'fixture-1', 'fixture-read-complete', 'ACTIVE' FROM account`, [scopeId, ACCOUNTS]);
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, started_at, finished_at, purpose) SELECT gen_random_uuid(), $1, id, 'SCHEDULED', gen_random_uuid()::text, 1, 'SUCCEEDED', now() - interval '3 days', now() - interval '3 days', 'POST_METRICS' FROM scope_accounts", [scopeId]);
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) SELECT gen_random_uuid(), $1, id, id || '-' || n, now() - n * interval '20 hours', now() - n * interval '20 hours', 'OFFICIAL_API' FROM scope_accounts, generate_series(4, $2::int + 3) n", [scopeId, POSTS]);
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes, impressions)
     SELECT gen_random_uuid(), $1, posts.account_id, posts.id, binding.id, run.id, gen_random_uuid()::text, posts.published_at + n * interval '3 hours', posts.published_at + n * interval '3 hours', 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', 'fixture-1', 'observation-manual-stub-v1', 'EXACT',
            jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', (n * 3)::text), 'impressions', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', (n * 90)::text)), n * 3, n * 90
     FROM posts JOIN collector_bindings binding ON binding.account_id = posts.account_id JOIN collection_runs run ON run.account_id = posts.account_id, generate_series(1, $2::int) n`, [scopeId, READINGS]);
  await pool.query("ANALYZE");
  const post = (await pool.query("SELECT id FROM posts LIMIT 1")).rows[0].id;
  const client = await pool.connect();
  let cookie;
  try { cookie = sessionCookie((await createSession(client, { userId: owner, authenticationDomain: "example.com" })).token, false).split(";")[0]; } finally { client.release(); }
  console.log(`machine: ${cpus().length} CPUs (${cpus()[0].model}), Node ${process.version}`);
  console.log(`data: 1 workspace, ${ACCOUNTS} accounts, ${ACCOUNTS * POSTS} posts, ${ACCOUNTS * POSTS * READINGS} readings; one API process with 8 database connections`);

  api = spawn(process.execPath, [`${root}apps/api/dist/main.js`], { env, stdio: "ignore" });
  const base = `http://127.0.0.1:${PORT}/api/v1`;
  for (let wait = 0; ; wait += 1) { try { await fetch(`${base}/health`); break; } catch { if (wait > 100) throw new Error("the API did not start"); await new Promise((resolve) => setTimeout(resolve, 100)); } }
  console.log("readers  requests/s  p50 ms  p95 ms  max ms  failed  route");
  for (const [route, readers] of [["posts/:id/analytics", 1], ["posts/:id/analytics", 16], ["posts/:id/analytics", 64], ["overview", 1], ["overview", 16], ["collection-status", 16]]) {
    const times = []; let failed = 0;
    const until = Date.now() + SECONDS * 1000, started = Date.now();
    await Promise.all(Array.from({ length: readers }, async () => {
      while (Date.now() < until) {
        const from = performance.now();
        const response = await fetch(`${base}/scopes/${scopeId}/${route.replace(":id", post)}`, { headers: { cookie } }).catch(() => null);
        await response?.arrayBuffer();
        if (response?.status !== 200) failed += 1;
        times.push(performance.now() - from);
      }
    }));
    const rate = times.length / ((Date.now() - started) / 1000);
    console.log([String(readers).padStart(7), rate.toFixed(0).padStart(11), quantile(times, 0.5).toFixed(0).padStart(7), quantile(times, 0.95).toFixed(0).padStart(7), Math.max(...times).toFixed(0).padStart(7), String(failed).padStart(7), ` ${route}`].join(" "));
  }
  console.log(`API memory: ${(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${api.pid}/status`, "utf8"))[1]) / 1024).toFixed(0)} MB`);

  await pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, effective_version) VALUES ($1, '[]', '1 minutes', 0, 1000000, 0, 0, 1)", [randomUUID()]);
  await pool.query("INSERT INTO provider_allowances (id, provider, funding, total_units, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', 1000000, 'fixture-pricing-1', 'OPERATOR')", [randomUUID()]);
  const runtime = fixtureCollectorRuntime({
    adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS.find((item) => item.capabilityVersion === "fixture-read-complete"),
    fetchPostMetrics: async (_context, request) => { const observedAt = new Date(); return { observedAt, reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@${observedAt.toISOString()}`, metrics: request.fields.map((name) => ({ name, availability: "PRESENT", quality: "EXACT", value: "5" })) })) }; },
  });
  const options = { pool, registry: createCollectorRegistry([runtime], { allowFixtures: true, nodeEnv: "test" }), paidCollectionEnabled: false, workerId: "worker:load" };
  await pool.query("INSERT INTO collection_schedules (account_id, scope_id, purpose, next_run_at) SELECT id, scope_id, purpose, CASE purpose WHEN 'POST_METRICS' THEN now() ELSE now() + interval '1 day' END FROM scope_accounts, unnest(ARRAY['DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS']) purpose");
  sender = await startQueueSender(url.toString());
  const planning = performance.now();
  let planned = 0;
  for (let tick = 0; tick < 10 && planned < ACCOUNTS; tick += 1) planned += (await runSchedulerTick({ ...options, boss: sender.boss })).planned.length;
  console.log(`scheduler: ${planned} jobs planned in ${(performance.now() - planning).toFixed(0)} ms`);
  // The worker takes one job per half-second look; a bounded sample shows the rate.
  const draining = performance.now(), log = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => String(chunk).startsWith('{"service"') ? true : log(chunk, ...rest);
  worker = await startCommandWorker(url.toString(), { handlers: collectionHandlers(options) });
  await new Promise((resolve) => setTimeout(resolve, 8000));
  const done = await pool.query("SELECT count(*)::int AS jobs, (SELECT count(*)::int FROM post_snapshots WHERE collected_at > now() - interval '30 seconds') AS readings, (SELECT count(*)::int FROM budget_reservations WHERE state = 'CONFIRMED') AS confirmed FROM application_jobs WHERE state = 'SUCCEEDED'");
  const seconds = (performance.now() - draining) / 1000;
  console.log(`one worker: ${done.rows[0].jobs} jobs (${done.rows[0].readings} readings stored, ${done.rows[0].confirmed} calls counted) in ${seconds.toFixed(1)} s, ${(done.rows[0].jobs / seconds).toFixed(1)} jobs/s with a provider that answers at once`);
} finally {
  await worker?.shutdown();
  await sender?.stop();
  if (api && api.exitCode === null) { const ended = new Promise((resolve) => api.once("exit", resolve)); api.kill("SIGTERM"); await ended; }
  await pool.end();
  await admin('DROP DATABASE IF EXISTS "irl_measure_load" WITH (FORCE)');
}
