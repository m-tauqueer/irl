// Measures the query plans of the P05 analytics functions on a seeded fixture database.
// Usage: pnpm --filter @ca/identity build && node packages/identity/scripts/measure-analytics-plans.mjs [output-file]
// Needs TEST_ADMIN_DATABASE_URL (a superuser on a disposable PostgreSQL); it drops and recreates irl_analytics_plans.
// Plans come from auto_explain (ANALYZE, BUFFERS) on the exact statements the functions issue.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { audienceChange, createWorkspace, exportCsv, listPostFacts, loadPostAnalytics, loadPostCohort, reportChoices, scopeOverview } from "../dist/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_analytics_plans";
const output = process.argv[2];
// Optional per-statement timeout (ms); a case that exceeds it is recorded as timed out rather than measured.
const statementTimeoutMs = Number(process.env.MEASURE_STATEMENT_TIMEOUT_MS ?? 0);
// MEASURE_REUSE=1 measures an already seeded database (for example after applying a new migration).
const reuse = process.env.MEASURE_REUSE === "1";
const NOW = new Date("2026-12-20T00:00:00.000Z");
const SCOPES = 4;
const ACCOUNTS_PER_SCOPE = 3;
const POSTS_PER_ACCOUNT = 730; // one post every 12 hours for a year
// Observation ages follow the polling bands: hourly to 1 day, 4-hourly to 7 days, daily to 30 days, weekly to 90 days.
const AGES = [
  ...Array.from({ length: 24 }, (_, index) => index + 1),
  ...Array.from({ length: 36 }, (_, index) => 28 + 4 * index),
  ...Array.from({ length: 23 }, (_, index) => 192 + 24 * index),
  ...Array.from({ length: 8 }, (_, index) => 888 + 168 * index),
];

const url = new URL(adminUrl);
url.pathname = `/${databaseName}`;
if (!reuse) {
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${databaseName}"`);
await admin.end();
}
execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });

const seedPool = new pg.Pool({ connectionString: url.toString(), max: 2 });
const owner = "00000000-0000-4000-8000-00000000a001";
const seedStarted = performance.now();
const scopes = [];
if (!reuse) {
await seedPool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2025-01-01T00:00:00.000Z')");
await seedPool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'plans', 'plans@example.com', 'example.com')", [owner]);
for (let index = 0; index < SCOPES; index += 1) scopes.push((await createWorkspace(seedPool, { ownerUserId: owner, name: `Plans ${index}` })).scopeId);
for (const scopeId of scopes) {
  for (let index = 0; index < ACCOUNTS_PER_SCOPE; index += 1) {
    await seedPool.query(
      `WITH account AS (
         INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since)
         VALUES (gen_random_uuid(), $1, 'x', $2, 'UNVERIFIED', 'MANUAL_ONLY', '2025-01-01T00:00:00Z') RETURNING id
       ), binding AS (
         INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
         SELECT gen_random_uuid(), $1, id, 'OFFICIAL_API', 'x-v2', 'x-v2', 'ACTIVE' FROM account RETURNING id, account_id
       ), run AS (
         INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at)
         SELECT gen_random_uuid(), $1, account_id, 'SCHEDULED', gen_random_uuid()::text, 1, 'SUCCEEDED', $3 FROM binding RETURNING id, account_id
       ), posts AS (
         INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source)
         SELECT gen_random_uuid(), $1, run.account_id, 'p-' || n, $3::timestamptz - n * interval '12 hours', $3::timestamptz - n * interval '12 hours' + interval '5 minutes', 'OFFICIAL_API'
         FROM run, generate_series(1, $4::int) AS n RETURNING id, account_id, published_at
       )
       INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, impressions, likes, replies, reposts)
       SELECT gen_random_uuid(), $1, posts.account_id, posts.id, binding.id, run.id, gen_random_uuid()::text,
              posts.published_at + age * interval '1 hour', posts.published_at + age * interval '1 hour' + interval '30 seconds',
              'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', 'x-v2', 'observation-manual-stub-v1', 'EXACT',
              jsonb_build_object('impressions', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', v.imp::text), 'likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', v.likes::text),
                                 'replies', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', v.replies::text), 'reposts', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', v.reposts::text)),
              v.imp, v.likes, v.replies, v.reposts
       FROM posts JOIN binding ON binding.account_id = posts.account_id JOIN run ON run.account_id = posts.account_id
       CROSS JOIN unnest($5::int[]) AS age
       CROSS JOIN LATERAL (SELECT (300 * sqrt(age))::bigint AS imp, (10 * sqrt(age))::bigint AS likes, sqrt(age)::bigint AS replies, (sqrt(age) / 2)::bigint AS reposts) v
       WHERE posts.published_at + age * interval '1 hour' <= $3`,
      [scopeId, `acct-${index}`, NOW, POSTS_PER_ACCOUNT, AGES],
    );
  }
  // Follower observations every 6 hours for a year per account.
  await seedPool.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
     SELECT gen_random_uuid(), $1, b.account_id, b.id, r.id, gen_random_uuid()::text, $2::timestamptz - n * interval '6 hours', $2::timestamptz - n * interval '6 hours' + interval '30 seconds',
            'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', 'x-v2', 'observation-manual-stub-v1', 'EXACT', jsonb_build_object('followers', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', (10000 + n)::text)), 10000 + n
     FROM collector_bindings b JOIN collection_runs r ON r.account_id = b.account_id, generate_series(0, 1459) AS n
     WHERE b.scope_id = $1`,
    [scopeId, NOW],
  );
}
// A self-reported account in the measured scope with manual observations and corrections (5% of rows).
await seedPool.query(
  `WITH account AS (
     INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since)
     VALUES (gen_random_uuid(), $1, 'x', 'manual', 'UNVERIFIED', 'MANUAL_ONLY', '2025-01-01T00:00:00Z') RETURNING id
   ), binding AS (
     INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
     SELECT gen_random_uuid(), $1, id, 'MANUAL', 'manual-1', 'manual-1', 'ACTIVE' FROM account RETURNING id, account_id
   ), run AS (
     INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at)
     SELECT gen_random_uuid(), $1, account_id, 'MANUAL', gen_random_uuid()::text, 1, 'SUCCEEDED', $2 FROM binding RETURNING id, account_id
   ), posts AS (
     INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source)
     SELECT gen_random_uuid(), $1, run.account_id, 'm-' || n, $2::timestamptz - n * interval '1 day', $2::timestamptz - n * interval '1 day', 'MANUAL'
     FROM run, generate_series(1, 365) AS n RETURNING id, account_id, published_at
   )
   INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
   SELECT gen_random_uuid(), $1, posts.account_id, posts.id, binding.id, run.id, gen_random_uuid()::text, posts.published_at + age * interval '1 hour', posts.published_at + age * interval '1 hour',
          'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', 'EXACT', jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', (5 * age)::text)), 5 * age
   FROM posts JOIN binding ON binding.account_id = posts.account_id JOIN run ON run.account_id = posts.account_id CROSS JOIN unnest(ARRAY[1, 6, 24, 72, 168]) AS age
   WHERE posts.published_at + age * interval '1 hour' <= $2`,
  [scopes[0], NOW],
);
await seedPool.query(
  `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, likes)
   SELECT gen_random_uuid(), scope_id, account_id, post_id, binding_id, collection_run_id, gen_random_uuid()::text, observed_at, collected_at + interval '1 day', measurement_kind, source_kind, trust, source_version, metric_schema_version, quality,
          jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', (likes + 1)::text)), id, likes + 1
   FROM post_snapshots WHERE source_kind = 'MANUAL' AND scope_id = $1 AND random() < 0.05`,
  [scopes[0]],
);
} else {
  scopes.push(...(await seedPool.query("SELECT id FROM scopes WHERE workspace_name = 'Plans 0'")).rows.map((row) => row.id));
}
await seedPool.query("ANALYZE");
const seedMs = Math.round(performance.now() - seedStarted);
const volume = (await seedPool.query(`SELECT (SELECT count(*) FROM posts)::int AS posts, (SELECT count(*) FROM post_snapshots)::int AS post_snapshots,
  (SELECT count(*) FROM post_snapshots WHERE supersedes_snapshot_id IS NOT NULL)::int AS corrections, (SELECT count(*) FROM account_snapshots)::int AS account_snapshots,
  (SELECT count(*) FROM posts WHERE scope_id = $1)::int AS scope_posts, (SELECT count(*) FROM post_snapshots WHERE scope_id = $1)::int AS scope_snapshots`, [scopes[0]])).rows[0];
const indexes = (await seedPool.query("SELECT indexname FROM pg_indexes WHERE tablename IN ('posts', 'post_snapshots', 'account_snapshots') ORDER BY tablename, indexname")).rows.map((row) => row.indexname);
const sample = (await seedPool.query(
  `SELECT (SELECT id FROM posts WHERE scope_id = $1 AND published_at = $2::timestamptz - interval '48 hours' AND metadata_source = 'OFFICIAL_API' LIMIT 1) AS recent,
          (SELECT id FROM posts WHERE scope_id = $1 AND published_at = $2::timestamptz - interval '60 days' AND metadata_source = 'OFFICIAL_API' LIMIT 1) AS older,
          (SELECT account_id FROM posts WHERE scope_id = $1 AND metadata_source = 'OFFICIAL_API' LIMIT 1) AS account`,
  [scopes[0], NOW],
)).rows[0];
await seedPool.end();

// Every connection loads auto_explain and sends each plan back as a NOTICE.
let captured = [];
const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
pool.on("connect", (client) => {
  client.on("notice", (notice) => { if (notice.message.includes("Query Text:")) captured.push(notice.message); });
  client.query(`LOAD 'auto_explain'; SET statement_timeout = ${statementTimeoutMs}; SET auto_explain.log_min_duration = 0; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on; SET auto_explain.log_timing = on; SET auto_explain.log_level = notice`);
});

const scopeId = scopes[0];
const cutoff = NOW;
const cases = [
  ["post analytics, 2-day-old post", () => loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: sample.recent, asOf: NOW, knowledgeCutoffAt: cutoff })],
  ["post analytics, 60-day-old post", () => loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId: sample.older, asOf: NOW, knowledgeCutoffAt: cutoff })],
  ["cohort detail (likes), 2-day-old post", () => loadPostCohort(pool, { actorUserId: owner, scopeId, postId: sample.recent, metric: "likes", asOf: NOW, knowledgeCutoffAt: cutoff })],
  ["overview, 7-day window", () => scopeOverview(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 7 * 86400000), to: NOW, knowledgeCutoffAt: cutoff })],
  ["overview, 90-day window", () => scopeOverview(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 90 * 86400000), to: NOW, knowledgeCutoffAt: cutoff })],
  ["overview, 366-day window (maximum)", () => scopeOverview(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 366 * 86400000), to: NOW, knowledgeCutoffAt: cutoff })],
  ["post facts page 1 (limit 50, 30 days)", () => listPostFacts(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 50 })],
  ["post facts page 2 via cursor (limit 50, 30 days)", async () => {
    const first = await listPostFacts(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 50 });
    captured = []; // measure only the cursor page
    await listPostFacts(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 50, cursor: first.nextCursor });
  }],
  ...["likes", "engagement_rate", "growth.impressions"].flatMap((sort) => [30, 366].map((days) => [`post facts by ${sort} (limit 20, ${days} days)`, () => listPostFacts(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - days * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 20, sort })])),
  ["post facts by likes page 2 via cursor (limit 20, 366 days)", async () => {
    const range = { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 366 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 20, sort: "likes" };
    const first = await listPostFacts(pool, range);
    captured = [];
    await listPostFacts(pool, { ...range, cursor: first.nextCursor });
  }],
  ["post facts, search without a match (366 days)", () => listPostFacts(pool, { actorUserId: owner, scopeId, from: new Date(NOW.getTime() - 366 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 20, search: "no such post" })],
  ["report choices", () => reportChoices(pool, { actorUserId: owner, scopeId })],
  ["readings CSV, whole scope", async () => { for await (const part of exportCsv(pool, { actorUserId: owner, scopeId, file: "readings" })) void part; }],
  ["audience page 2 via cursor (30 days, limit 100)", async () => {
    const first = await audienceChange(pool, { actorUserId: owner, scopeId, accountId: sample.account, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 100 });
    captured = [];
    await audienceChange(pool, { actorUserId: owner, scopeId, accountId: sample.account, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 100, cursor: first.observations.nextCursor });
  }],
  ["audience, 30 days, limit 100", () => audienceChange(pool, { actorUserId: owner, scopeId, accountId: sample.account, from: new Date(NOW.getTime() - 30 * 86400000), to: NOW, knowledgeCutoffAt: cutoff, limit: 100 })],
];
// Warm the cache once so timings reflect a running server rather than a cold start.
for (const [, run] of cases) await run().catch(() => undefined);
const report = [];
const lines = [];
for (const [name, run] of cases) {
  captured = [];
  let started = performance.now();
  const failure = await run().then(() => null, (error) => (error?.code === "57014" ? `timed out after ${statementTimeoutMs} ms` : `failed: ${error?.message}`));
  const wallMs = Math.round((performance.now() - started) * 10) / 10;
  const plans = captured.filter((plan) => !/Query Text: (BEGIN|COMMIT|ROLLBACK|SET|LOAD)/.test(plan));
  const heavy = plans.filter((plan) => /Seq Scan on (post_snapshots|posts|account_snapshots)/.test(plan));
  const slowest = plans.map((plan) => ({ ms: Number(/duration: ([\d.]+) ms/.exec(plan)?.[1] ?? 0), text: plan })).sort((left, right) => right.ms - left.ms)[0];
  report.push({ name, wallMs, ...(failure ? { failure } : {}), statements: plans.length, seqScansOnLargeTables: heavy.length, slowestStatementMs: slowest?.ms ?? 0 });
  lines.push(`=== ${name}: ${failure ?? "completed"}, wall ${wallMs} ms, ${plans.length} statements, ${heavy.length} with a sequential scan on a large table`);
  for (const plan of plans) lines.push(plan, "");
}
await pool.end();
const header = [
  `Seeded ${JSON.stringify(volume)} in ${seedMs} ms; NOW=${NOW.toISOString()}.`,
  `Indexes: ${indexes.join(", ")}`,
];
if (output) writeFileSync(output, [...header, "", ...lines].join("\n"));
process.stdout.write(`${header.join("\n")}\n${JSON.stringify(report, null, 2)}\n`);
