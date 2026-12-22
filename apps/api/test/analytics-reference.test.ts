import "reflect-metadata";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";
import pg from "pg";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { API_PREFIX } from "@ca/contracts";

// P05.S03.T02 golden reference dataset: hand-calculated expected values pushed through
// PostgreSQL -> analytics -> the HTTP API (real Nest app, session cookie, error filter).
// Every expected number below is derived in the comment next to it, not copied from output.

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_api_reference";
const databaseUrl = new URL(adminUrl);
databaseUrl.pathname = `/${databaseName}`;
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: databaseUrl.toString(), APP_BASE_URL: "https://irl.example", API_BASE_URL: "http://127.0.0.1:3001",
  INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z", SESSION_SECRET: "s".repeat(32),
  CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), CREDENTIAL_ENCRYPTION_KEY_ID: "fixture",
  GOOGLE_CLIENT_ID: "fixture-client", GOOGLE_CLIENT_SECRET: "fixture-secret", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
});

const H = 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);
const plus = (base: Date, hours: number) => new Date(base.getTime() + hours * H);

let pool: pg.Pool;
let app: INestApplication;
let base = "";
let cookie = "";
let strangerCookie = "";
const ids: Record<string, string> = {};

type Source = "OFFICIAL" | "MANUAL";
const SOURCES: Record<Source, [string, string, string]> = { OFFICIAL: ["OFFICIAL_API", "API_VERIFIED", "x-v2"], MANUAL: ["MANUAL", "SELF_REPORTED", "manual"] };

async function account(scopeId: string, handle: string): Promise<{ id: string; scopeId: string; binding: Record<Source, string>; run: string }> {
  const id = randomUUID();
  await pool.query("INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since, created_at) VALUES ($1, $2, 'x', $3, 'UNVERIFIED', 'MANUAL_ONLY', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')", [id, scopeId, handle]);
  const binding = {} as Record<Source, string>;
  for (const source of ["OFFICIAL", "MANUAL"] as const) {
    binding[source] = randomUUID();
    await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, $4, 'x-v2', 'x-v2', 'ACTIVE')", [binding[source], scopeId, id, SOURCES[source][0]]);
  }
  const run = randomUUID();
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'SCHEDULED', $4, 1, 'SUCCEEDED', '2026-01-01T00:00:00Z')", [run, scopeId, id, `run-${run}`]);
  return { id, scopeId, binding, run };
}

async function post(owner: { id: string; scopeId: string }, publishedAt: Date): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, $5, $4, $4, 'OFFICIAL_API')", [id, owner.scopeId, owner.id, publishedAt, `ext-${id}`]);
  return id;
}

type Value = string | { approx: string } | { missing: string };
async function snapshot(owner: Awaited<ReturnType<typeof account>>, postId: string, observedAt: Date, metrics: Partial<Record<"impressions" | "likes" | "replies" | "reposts", Value>>, extra: { source?: Source; supersedes?: string; collectedAt?: Date } = {}): Promise<string> {
  const id = randomUUID();
  const [kind, trust, version] = SOURCES[extra.source ?? "OFFICIAL"];
  const metadata: Record<string, unknown> = {};
  const columns: Record<string, string | null> = { impressions: null, likes: null, replies: null, reposts: null };
  for (const [name, value] of Object.entries(metrics)) {
    if (typeof value === "string") { metadata[name] = { availability: "PRESENT", quality: "EXACT", value }; columns[name] = value; }
    else if (value && "approx" in value) metadata[name] = { availability: "PRESENT", quality: "APPROXIMATE", display: value.approx };
    else if (value) metadata[name] = { availability: value.missing, quality: "EXACT" };
  }
  const approximate = Object.values(metrics).some((value) => typeof value === "object" && value !== null && "approx" in value);
  await pool.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, impressions, likes, replies, reposts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', $10, $11, $12, 'observation-manual-stub-v1', $13, $14::jsonb, $15, $16, $17, $18, $19)`,
    [id, owner.scopeId, owner.id, postId, owner.binding[extra.source ?? "OFFICIAL"], owner.run, `key-${id}`, observedAt, extra.collectedAt ?? observedAt, kind, trust, version,
      approximate ? "APPROXIMATE" : "EXACT", JSON.stringify(metadata), extra.supersedes ?? null, columns.impressions, columns.likes, columns.replies, columns.reposts],
  );
  return id;
}

async function followers(owner: Awaited<ReturnType<typeof account>>, observedAt: Date, value: Value): Promise<void> {
  const exact = typeof value === "string";
  await pool.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
     VALUES ($1, $2, $3, $4, $5, $9, $6, $6, 'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', 'x-v2', 'observation-manual-stub-v1', 'EXACT', $7::jsonb, $8)`,
    [randomUUID(), owner.scopeId, owner.id, owner.binding.OFFICIAL, owner.run, observedAt, JSON.stringify({ followers: exact ? { availability: "PRESENT", quality: "EXACT", value } : { availability: (value as { missing: string }).missing, quality: "EXACT" } }), exact ? value : null, `followers-${randomUUID()}`],
  );
}

async function get(path: string, sessionCookie = cookie): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}${path}`, { headers: sessionCookie ? { cookie: sessionCookie } : {} });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test.before(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: databaseUrl.toString() }, stdio: "pipe" });
  pool = new pg.Pool({ connectionString: databaseUrl.toString(), max: 2 });
  const { createSession, createWorkspace } = await import("@ca/identity");
  const owner = randomUUID();
  const stranger = randomUUID();
  for (const [id, label] of [[owner, "golden"], [stranger, "stranger"]] as const) {
    await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, label, `${label}@example.com`]);
  }
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Golden" })).scopeId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: stranger, name: "Elsewhere" })).scopeId;
  ids.scope = scopeId;
  ids.otherScope = otherScope;
  for (const [userId, key] of [[owner, "owner"], [stranger, "stranger"]] as const) {
    const client = await pool.connect();
    try {
      const session = await createSession(client, { userId, authenticationDomain: "example.com" });
      if (key === "owner") cookie = `irl_session=${session.token}`; else strangerCookie = `irl_session=${session.token}`;
    } finally { client.release(); }
  }

  const golden = await account(scopeId, "golden");
  const manual = await account(scopeId, "golden-manual");
  const second = await account(scopeId, "golden-b");
  const foreign = await account(otherScope, "foreign");
  ids.golden = golden.id;

  // Post A: the METRICS 1/3/6-hour impressions example, with likes/replies/reposts.
  const PA = at("2026-11-20T00:00:00Z");
  ids.A = await post(golden, PA);
  await snapshot(golden, ids.A, plus(PA, 1), { impressions: "1200", likes: "30", replies: "3", reposts: "2" });
  ids.A3 = await snapshot(golden, ids.A, plus(PA, 3), { impressions: "4000", likes: "80", replies: "8", reposts: "4" });
  ids.A6 = await snapshot(golden, ids.A, plus(PA, 6), { impressions: "7200", likes: "150", replies: "12", reposts: "6" });
  // Cohort references R1..R10 (5+k days earlier): likes 3 h = v - 30, 6 h = v with v = 90 + 10k.
  for (let k = 1; k <= 10; k += 1) {
    const published = new Date(PA.getTime() - (k + 5) * 24 * H);
    const id = await post(golden, published);
    await snapshot(golden, id, plus(published, 3), { likes: String(90 + 10 * k - 30) });
    await snapshot(golden, id, plus(published, 6), { likes: String(90 + 10 * k) });
  }
  // R11: approximate at 6 h (not exact evidence). R12: a self-reported value (incompatible source).
  const r11 = await post(golden, new Date(PA.getTime() - 16 * 24 * H));
  await snapshot(golden, r11, plus(new Date(PA.getTime() - 16 * 24 * H), 6), { likes: { approx: "1.2K" } });
  const r12 = await post(golden, new Date(PA.getTime() - 17 * 24 * H));
  await snapshot(golden, r12, plus(new Date(PA.getTime() - 17 * 24 * H), 6), { likes: "500" }, { source: "MANUAL" });

  // Post B (self-reported): 100 at 10:30, 205 at 13:00 corrected to 250; replies not returned; impressions approximate.
  const PB = at("2026-11-15T10:00:00Z");
  ids.B = await post(manual, PB);
  await snapshot(manual, ids.B, at("2026-11-15T10:30:00Z"), { likes: "100", replies: { missing: "NOT_RETURNED" }, impressions: { approx: "1.2K" } }, { source: "MANUAL" });
  const wrong = await snapshot(manual, ids.B, at("2026-11-15T13:00:00Z"), { likes: "205", replies: { missing: "NOT_RETURNED" }, impressions: { approx: "1.2K" } }, { source: "MANUAL" });
  ids.B13 = await snapshot(manual, ids.B, at("2026-11-15T13:00:00Z"), { likes: "250", replies: { missing: "NOT_RETURNED" }, impressions: { approx: "1.2K" } }, { source: "MANUAL", supersedes: wrong, collectedAt: at("2026-11-16T00:00:00Z") });
  // Post C: one observation of exact zeros. Post D: counts above 2^53.
  ids.C = await post(second, at("2026-11-18T00:00:00Z"));
  await snapshot(second, ids.C, at("2026-11-18T02:00:00Z"), { impressions: "0", likes: "0", replies: "0", reposts: "0" });
  ids.D = await post(second, at("2026-11-19T00:00:00Z"));
  await snapshot(second, ids.D, at("2026-11-19T01:00:00Z"), { likes: "9007199254740993" });
  await snapshot(second, ids.D, at("2026-11-19T03:00:00Z"), { likes: "9007199254740995" });
  // Three posts published at the same instant (keyset tie-break) and an undated post, outside the overview window.
  const ties = await account(scopeId, "golden-ties");
  ids.ties = ties.id;
  ids.tieIds = (await Promise.all([0, 1, 2].map(() => post(ties, at("2026-11-10T00:00:00Z"))))).join(",");
  ids.E = randomUUID();
  await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, $4, NULL, '2026-11-10T00:00:00Z', 'OFFICIAL_API')", [ids.E, scopeId, ties.id, `ext-${ids.E}`]);
  await snapshot(ties, ids.E, at("2026-11-10T01:00:00Z"), { likes: "1" });
  await snapshot(ties, ids.E, at("2026-11-10T02:00:00Z"), { likes: "3" });
  // Followers: 1000 -> (missing) -> 1090.
  await followers(golden, at("2026-11-15T00:00:00Z"), "1000");
  await followers(golden, at("2026-11-17T06:00:00Z"), { missing: "NOT_RETURNED" });
  await followers(golden, at("2026-11-20T12:00:00Z"), "1090");
  // Another scope's post.
  ids.foreignPost = await post(foreign, at("2026-11-20T00:00:00Z"));
  ids.foreignAccount = foreign.id;
  await snapshot(foreign, ids.foreignPost, at("2026-11-20T06:00:00Z"), { likes: "4242" });

  const { AppModule } = await import("../src/app.module.js");
  const { HttpContractFilter } = await import("../src/http-contract.js");
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix(API_PREFIX.slice(1));
  app.useGlobalFilters(new HttpContractFilter());
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}${API_PREFIX}`;
});

test.after(async () => {
  await app?.close();
  await pool?.end();
});

/** Recursively finds score/projection/forecast-like keys that carry a value. */
function forbiddenFacts(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => forbiddenFacts(item, `${path}[${index}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(/score|projection|projected|forecast|expectedReach|predicted/i.test(key) && child !== null ? [`${path}.${key}`] : []),
    ...forbiddenFacts(child, `${path}.${key}`),
  ]);
}

const A_QUERY = "asOf=2026-11-20T06:00:00.000Z&knowledgeCutoffAt=2026-11-20T06:00:05.000Z";

test("golden post A: irregular 1/3/6 h facts, engagement rate and same-age cohort match hand calculations", async () => {
  const { status, body } = await get(`/scopes/${ids.scope}/posts/${ids.A}/analytics?${A_QUERY}`);
  assert.equal(status, 200);
  const metrics = body.metrics as Record<string, Record<string, Record<string, unknown> & { [key: string]: unknown }>>;
  // impressions: 7200; (7200 - 4000) / 3 h = 1066.6667/h; v1 = 2800 / 2 = 1400, (1066.6667 - 1400) / (4.5 - 2) = -133.3333/h².
  assert.equal(metrics.impressions!.value, "7200");
  assert.deepEqual([metrics.impressions!.velocity!.perHour, metrics.impressions!.velocity!.intervalHours, metrics.impressions!.velocity!.startSnapshotId, metrics.impressions!.velocity!.endSnapshotId], [1066.6667, 3, ids.A3, ids.A6]);
  assert.deepEqual([metrics.impressions!.acceleration!.perHourSquared, metrics.impressions!.acceleration!.spanHours], [-133.3333, 5]);
  // likes: (150 - 80) / 3 = 23.3333/h; v1 = 50 / 2 = 25; (23.3333 - 25) / 2.5 = -0.6667/h².
  assert.deepEqual([metrics.likes!.value, metrics.likes!.velocity!.perHour, metrics.likes!.acceleration!.perHourSquared], ["150", 23.3333, -0.6667]);
  // core = 150 + 12 + 6 = 168; rate = 168 / 7200 = 0.023333 -> 0.0233 (2.3333%).
  assert.equal(metrics.core_engagements!.value, "168");
  assert.deepEqual(body.engagement, { denominator: "impressions", usesOlderReading: false, snapshotId: ids.A6, observedAt: "2026-11-20T06:00:00.000Z", status: "AVAILABLE", reason: null, numerator: "168", denominatorValue: "7200", rate: 0.0233, percent: 2.3333 });
  // Likes cohort at 6 h (tolerance 36 min): R1..R10 = 100..190, median (140 + 150) / 2 = 145;
  // 150 / 145 = 1.0345; +3.4483%; five lower and one equal: (5 + 0.5) / 10 = 55.
  const cohort = metrics.likes!.cohort!;
  assert.deepEqual([cohort.status, cohort.cohortSize, cohort.candidateCount, cohort.baseline, cohort.relativeMultiplier, cohort.relativeChangePercent, cohort.percentile, cohort.toleranceSeconds],
    ["AVAILABLE", 10, 12, "145", 1.0345, 3.4483, 55, 2160]);
  assert.deepEqual(cohort.excluded, { NO_OBSERVATION_AT_AGE: 1, INCOMPATIBLE_SOURCE: 1, COUNTER_DECREASE: 0, INTERVAL_MISMATCH: 0 });
  // Velocity cohort 3 h -> 6 h: every reference grew 30 in 3 h = 10/h; current 23.3333 -> multiplier 2.3333, percentile 100.
  const velocity = metrics.likes!.velocityCohort!;
  assert.deepEqual([velocity.status, velocity.baseline, velocity.relativeMultiplier, velocity.percentile], ["AVAILABLE", 10, 2.3333, 100]);
  // Impressions have no reference observations: an explicit building-baseline state, not a number.
  assert.deepEqual([metrics.impressions!.cohort!.status, metrics.impressions!.cohort!.baseline, metrics.impressions!.dataState], ["BASELINE_INSUFFICIENT", null, "BUILDING_BASELINE"]);
  assert.equal(metrics.likes!.dataState, "READY");
  assert.deepEqual([body.score, body.projection], [null, null]);
  assert.deepEqual(forbiddenFacts(body), []);
  assert.equal((body.formula as { algorithmVersion: string }).algorithmVersion, "analytics-v3");
  assert.equal((body.formula as { cohortVersion: string }).cohortVersion, "cohort-v2");

  const detail = await get(`/scopes/${ids.scope}/posts/${ids.A}/cohort?metric=likes&${A_QUERY}`);
  assert.equal(detail.status, 200);
  const references = (detail.body.count as { references: Array<{ value: string; ageDifferenceSeconds: number }> }).references;
  assert.deepEqual(references.map((reference) => reference.value), ["100", "110", "120", "130", "140", "150", "160", "170", "180", "190"]);
  assert.equal(references.every((reference) => reference.ageDifferenceSeconds === 0), true);
  assert.deepEqual(forbiddenFacts(detail.body), []);
});

test("golden posts B, C, D: corrections, missing, approximate, exact zero and large counts", async () => {
  const b = await get(`/scopes/${ids.scope}/posts/${ids.B}/analytics?asOf=2026-11-16T00:00:00.000Z&knowledgeCutoffAt=2026-11-16T00:00:00.000Z`);
  const bm = b.body.metrics as Record<string, Record<string, unknown> & { velocity: Record<string, unknown>; latestObservation: Record<string, unknown> }>;
  // The correction (250) replaces 205 at 13:00: (250 - 100) / 2.5 h = 60/h.
  assert.deepEqual([bm.likes!.value, bm.likes!.velocity.perHour, bm.likes!.velocity.intervalHours, bm.likes!.velocity.endSnapshotId], ["250", 60, 2.5, ids.B13]);
  // Missing and approximate stay null with their reason; approximate keeps its declared text.
  assert.deepEqual([bm.replies!.value, bm.replies!.reason], [null, "NOT_ENTERED"]);
  assert.deepEqual([bm.impressions!.value, bm.impressions!.reason, bm.impressions!.latestObservation.display], [null, "APPROXIMATE", "1.2K"]);
  assert.deepEqual([(b.body.engagement as Record<string, unknown>).status, (b.body.engagement as Record<string, unknown>).rate], ["MISSING_COMPONENT", null]);
  // Before the correction was learned, the replay uses 205: (205 - 100) / 2.5 = 42/h.
  const replay = await get(`/scopes/${ids.scope}/posts/${ids.B}/analytics?asOf=2026-11-16T00:00:00.000Z&knowledgeCutoffAt=2026-11-15T23:00:00.000Z`);
  assert.equal(((replay.body.metrics as Record<string, { velocity: { perHour: number } }>).likes!).velocity.perHour, 42);

  const c = await get(`/scopes/${ids.scope}/posts/${ids.C}/analytics?asOf=2026-11-18T06:00:00.000Z&knowledgeCutoffAt=2026-11-18T06:00:00.000Z`);
  const cm = c.body.metrics as Record<string, Record<string, unknown> & { velocity: Record<string, unknown> }>;
  // A measured zero is "0", not null; one observation has no velocity; a zero denominator gives no rate.
  assert.deepEqual([cm.likes!.value, cm.likes!.velocity.perHour, cm.likes!.velocity.reason, cm.likes!.dataState], ["0", null, "FEWER_THAN_TWO_EXACT_OBSERVATIONS", "SINGLE_OBSERVATION"]);
  assert.deepEqual([(c.body.engagement as Record<string, unknown>).status, (c.body.engagement as Record<string, unknown>).reason], ["UNAVAILABLE", "ZERO_DENOMINATOR"]);

  const d = await get(`/scopes/${ids.scope}/posts/${ids.D}/analytics?asOf=2026-11-19T03:00:00.000Z&knowledgeCutoffAt=2026-11-19T03:00:00.000Z`);
  const dm = d.body.metrics as Record<string, Record<string, unknown> & { velocity: Record<string, unknown> }>;
  // 9007199254740995 - 9007199254740993 = 2 over 2 h = 1/h (float64 subtraction gives (…996 - …992) / 2 h = 2/h).
  assert.deepEqual([dm.likes!.value, dm.likes!.velocity.perHour], ["9007199254740995", 1]);
  // An undated post can never have a same-age baseline: that is stated, not shown as "building".
  const e = await get(`/scopes/${ids.scope}/posts/${ids.E}/analytics?asOf=2026-11-10T03:00:00.000Z&knowledgeCutoffAt=2026-11-10T03:00:00.000Z`);
  const em = e.body.metrics as Record<string, Record<string, unknown> & { velocity: Record<string, unknown>; cohort: Record<string, unknown> }>;
  assert.deepEqual([em.likes!.velocity.perHour, em.likes!.dataState, em.likes!.cohort.status, em.likes!.cohort.reason], [2, "BASELINE_UNAVAILABLE", "UNAVAILABLE", "PUBLISHED_AT_MISSING"]);
  for (const body of [b.body, c.body, d.body, e.body]) assert.deepEqual(forbiddenFacts(body), []);
});

test("golden overview, post list and audience match hand calculations and paginate", async () => {
  const window = "from=2026-11-15T00:00:00.000Z&to=2026-11-21T00:00:00.000Z&knowledgeCutoffAt=2026-11-21T00:00:00.000Z";
  const { status, body } = await get(`/scopes/${ids.scope}/overview?${window}`);
  assert.equal(status, 200);
  const lifetime = (body.lifetime as Array<{ posts: number; metrics: Array<Record<string, unknown>>; weightedEngagementRate: Record<string, unknown> }>)[0]!;
  // Published in the window: A, B, C, D (references are older).
  assert.equal(lifetime.posts, 4);
  const metric = (name: string) => lifetime.metrics.find((item) => item.metric === name)!;
  // likes: 150 + 250 + 0 + 9007199254740995 = 9007199254741395.
  assert.deepEqual([metric("likes").total, metric("likes").postsWithValue], ["9007199254741395", 4]);
  // impressions: 7200 + 0; B approximate, D not returned.
  assert.deepEqual([metric("impressions").total, metric("impressions").missingReasons], ["7200", { APPROXIMATE: 1, NOT_RETURNED: 1 }]);
  // replies: 12 + 0; reposts 6 + 0; core 168 + 0.
  assert.deepEqual([metric("replies").total, metric("reposts").total, metric("core_engagements").total], ["12", "6", "168"]);
  // Weighted rate: only A qualifies: 168 / 7200.
  assert.deepEqual([lifetime.weightedEngagementRate.rate, lifetime.weightedEngagementRate.postsIncluded, lifetime.weightedEngagementRate.excluded], [0.0233, 1, { COMPONENT_REPLIES_NOT_ENTERED: 1, COMPONENT_REPLIES_NOT_RETURNED: 1, ZERO_DENOMINATOR: 1 }]);
  // Every post observed in the window was published in it: no start, so no window change (not a zero).
  const change = (body.windowChange as Array<{ metrics: Array<Record<string, unknown>> }>)[0]!.metrics.find((item) => item.metric === "likes")!;
  assert.deepEqual([change.status, change.netChange, change.reason, change.excluded], ["UNAVAILABLE", null, "NO_POST_HAS_A_COMPARABLE_START_AND_END", { PUBLISHED_IN_WINDOW_NO_START: 4 }]);
  // Followers: 1000 -> 1090 over 132 h = 0.6818/h, +9%; no post attribution.
  const audience = (body.audience as Array<Record<string, unknown>>).find((item) => item.accountId === ids.golden)!;
  assert.deepEqual([audience.net, audience.elapsedHours, audience.velocityPerHour, audience.growthPercent, audience.conversion], ["90", 132, 0.6818, 9, null]);
  assert.equal(JSON.stringify(body).includes("4242"), false);
  assert.deepEqual(forbiddenFacts(body), []);
  assert.deepEqual([(body.formula as Record<string, string>).algorithmVersion, (body.formula as Record<string, string>).cohortVersion], ["analytics-v3", "cohort-v2"]);

  // Growth since first reading: B 100 -> 250 = +150, A 30 -> 150 = +120, D +2 (above 2^53), C has one reading.
  const list = (await get(`/scopes/${ids.scope}/analytics/posts?${window}&sort=growth.likes`)).body.items as Array<{ postId: string; growthSinceFirst: Record<string, { change: string | null; reason: string | null }> }>;
  const since = (body.growthSinceFirst as Array<{ metrics: Array<Record<string, unknown>> }>)[0]!.metrics.find((item) => item.metric === "likes")!;
  const line = body.growthSeries as { basis: string; metric: string; points: Array<{ change: string }> };
  assert.deepEqual(list.map((item) => [item.postId, item.growthSinceFirst.likes!.change, item.growthSinceFirst.likes!.reason]), [[ids.B, "150", null], [ids.A, "120", null], [ids.D, "2", null], [ids.C, null, "ONE_READING"]]);
  assert.deepEqual([since.netChange, since.postsWithChange, since.excluded, line.basis, line.metric, line.points.at(-1)!.change], ["272", 3, { ONE_READING: 1 }, "sinceFirst", "likes", "272"]);

  const page1 = await get(`/scopes/${ids.scope}/analytics/posts?${window}&limit=2`);
  const items1 = page1.body.items as Array<{ postId: string; metrics: Record<string, { value: string | null; reason: string | null }> }>;
  assert.deepEqual(items1.map((item) => item.postId), [ids.A, ids.D]);
  assert.deepEqual(items1[1]!.metrics.likes, { value: "9007199254740995", reason: null, display: null });
  // E has no publication time: it is in no range, and is listed apart.
  assert.deepEqual([(page1.body.undated as { total: number }).total, (page1.body.undated as { items: Array<{ postId: string }> }).items.map((item) => item.postId)], [1, [ids.E]]);
  const page2 = await get(`/scopes/${ids.scope}/analytics/posts?${window}&limit=2&cursor=${encodeURIComponent(page1.body.nextCursor as string)}`);
  const items2 = page2.body.items as Array<{ postId: string; metrics: Record<string, { value: string | null; reason: string | null }> }>;
  assert.deepEqual(items2.map((item) => item.postId), [ids.C, ids.B]);
  assert.deepEqual(items2[1]!.metrics.impressions, { value: null, reason: "APPROXIMATE", display: "1.2K" });
  // The list reads the corrected 250, not the superseded 205.
  assert.deepEqual(items2[1]!.metrics.likes, { value: "250", reason: null, display: null });
  assert.equal(page2.body.nextCursor, null);
  assert.equal((page2.body.formula as Record<string, string>).algorithmVersion, "analytics-v3");
  // Three posts share one publication instant: pages of two walk them once each, in id order (newest first, id descending).
  const tieWindow = `from=2026-11-09T00:00:00.000Z&to=2026-11-11T00:00:00.000Z&knowledgeCutoffAt=2026-11-21T00:00:00.000Z&accountId=${ids.ties}&limit=2`;
  const tie1 = await get(`/scopes/${ids.scope}/analytics/posts?${tieWindow}`);
  const tie2 = await get(`/scopes/${ids.scope}/analytics/posts?${tieWindow}&cursor=${encodeURIComponent(tie1.body.nextCursor as string)}`);
  const walked = [...(tie1.body.items as Array<{ postId: string }>), ...(tie2.body.items as Array<{ postId: string }>)].map((item) => item.postId);
  assert.deepEqual(walked, ids.tieIds!.split(",").sort().reverse());
  assert.equal(tie2.body.nextCursor, null);

  const audiencePage = await get(`/scopes/${ids.scope}/audience?accountId=${ids.golden}&${window}&limit=2`);
  const observations = audiencePage.body.observations as { items: Array<{ value: string | null; availability: string }>; nextCursor: string | null };
  assert.deepEqual(observations.items.map((item) => [item.value, item.availability]), [["1000", "PRESENT"], [null, "NOT_RETURNED"]]);
  const audiencePage2 = await get(`/scopes/${ids.scope}/audience?accountId=${ids.golden}&${window}&limit=2&cursor=${encodeURIComponent(observations.nextCursor!)}`);
  const observations2 = audiencePage2.body.observations as { items: Array<{ value: string | null }>; nextCursor: string | null };
  assert.deepEqual([observations2.items.map((item) => item.value), observations2.nextCursor], [["1090"], null]);
  // A follower cursor is refused by the post list.
  const crossed = await get(`/scopes/${ids.scope}/analytics/posts?${window}&cursor=${encodeURIComponent(observations.nextCursor!)}`);
  assert.deepEqual([crossed.status, crossed.body.code], [400, "VALIDATION_ERROR"]);
});

test("API refuses forged scopes and subjects, excessive ranges, future boundaries and malformed paging", async () => {
  const expect = async (path: string, status: number, code: string, sessionCookie = cookie) => {
    const response = await get(path, sessionCookie);
    assert.deepEqual([response.status, response.body.code], [status, code], path);
  };
  await expect(`/scopes/${ids.scope}/overview`, 401, "UNAUTHENTICATED", "");
  await expect(`/scopes/${ids.otherScope}/overview`, 403, "FORBIDDEN_SCOPE");
  await expect(`/scopes/${ids.scope}/overview`, 403, "FORBIDDEN_SCOPE", strangerCookie);
  await expect(`/scopes/${ids.scope}/posts/${ids.foreignPost}/analytics`, 404, "NOT_FOUND");
  await expect(`/scopes/${ids.scope}/posts/${ids.foreignPost}/cohort`, 404, "NOT_FOUND");
  await expect(`/scopes/${ids.scope}/audience?accountId=${ids.foreignAccount}`, 404, "NOT_FOUND");
  await expect(`/scopes/${ids.scope}/overview?accountId=${ids.foreignAccount}`, 404, "NOT_FOUND");
  await expect(`/scopes/${ids.scope}/posts/not-a-uuid/analytics`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/overview?from=2025-01-01T00:00:00Z&to=2026-11-20T00:00:00Z`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/analytics/posts?from=2026-11-20T00:00:00Z&to=2026-11-01T00:00:00Z`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/overview?knowledgeCutoffAt=2999-01-01T00:00:00Z`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/posts/${ids.A}/analytics?asOf=not-a-date`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/posts/${ids.A}/analytics?asOf=2026-11-20T00:00:00Z&asOf=2026-11-21T00:00:00Z`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/posts/${ids.A}/cohort?metric=plays`, 400, "VALIDATION_ERROR");
  for (const limit of ["0", "101", "abc", "1e1"]) await expect(`/scopes/${ids.scope}/analytics/posts?limit=${limit}`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/analytics/posts?cursor=garbage`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/audience?accountId=${ids.golden}&cursor=${Buffer.from(JSON.stringify({ version: 1, id: "x", sort: "2026-11-15T00:00:00Z" })).toString("base64url")}`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/audience`, 400, "VALIDATION_ERROR");
  // New endpoints: another scope, a non-member, a foreign account, a forged structured cursor, excessive range.
  await expect(`/scopes/${ids.otherScope}/analytics/posts`, 403, "FORBIDDEN_SCOPE");
  await expect(`/scopes/${ids.scope}/analytics/posts`, 403, "FORBIDDEN_SCOPE", strangerCookie);
  await expect(`/scopes/${ids.otherScope}/posts/${ids.foreignPost}/cohort`, 403, "FORBIDDEN_SCOPE");
  await expect(`/scopes/${ids.scope}/posts/${ids.A}/cohort`, 403, "FORBIDDEN_SCOPE", strangerCookie);
  await expect(`/scopes/${ids.scope}/analytics/posts?accountId=${ids.foreignAccount}`, 404, "NOT_FOUND");
  await expect(`/scopes/${ids.scope}/analytics/posts?cursor=${Buffer.from(JSON.stringify({ version: 1, id: "x", sort: "posts|2026-11-15T00:00:00.000Z" })).toString("base64url")}`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/analytics/posts?cursor=${Buffer.from(JSON.stringify({ version: 1, id: ids.A, sort: "posts|-010000-01-01T00:00:00Z" })).toString("base64url")}`, 400, "VALIDATION_ERROR");
  await expect(`/scopes/${ids.scope}/analytics/posts?from=2025-01-01T00:00:00Z&to=2026-11-20T00:00:00Z`, 400, "VALIDATION_ERROR");
  // Sorting, filters, chart choice, CSV files and report choices.
  for (const query of ["sort=score", "sort=growth.score", "sort=likes&sort=replies", "order=up", "platform=X;", `q=${"x".repeat(201)}`]) await expect(`/scopes/${ids.scope}/analytics/posts?${query}`, 400, "VALIDATION_ERROR");
  for (const query of ["chartMetric=plays", "chartBasis=all", "chartPlatform=%27"]) await expect(`/scopes/${ids.scope}/overview?${query}`, 400, "VALIDATION_ERROR");
  for (const path of ["export/posts.csv", "export/readings.csv", "report-choices"]) {
    await expect(`/scopes/${ids.scope}/${path}`, 401, "UNAUTHENTICATED", "");
    await expect(`/scopes/${ids.scope}/${path}`, 403, "FORBIDDEN_SCOPE", strangerCookie);
    await expect(`/scopes/${ids.otherScope}/${path}`, 403, "FORBIDDEN_SCOPE");
  }
  for (const file of ["posts", "readings"]) {
    await expect(`/scopes/${ids.scope}/export/${file}.csv?accountId=${ids.foreignAccount}`, 404, "NOT_FOUND");
    await expect(`/scopes/${ids.scope}/export/${file}.csv?accountId=x`, 400, "VALIDATION_ERROR");
  }
  // Instants must be ISO 8601 with a zone and not before 2000; pre-epoch values never reach PostgreSQL.
  for (const value of ["-010000-01-01T00:00:00Z", "1", "Mon, 01 Jan 2024 00:00:00 GMT", "2026-11-20T00:00:00", "1999-12-31T23:59:59Z"]) {
    await expect(`/scopes/${ids.scope}/posts/${ids.A}/analytics?asOf=${encodeURIComponent(value)}`, 400, "VALIDATION_ERROR");
  }
  await expect(`/scopes/${ids.scope}/overview?from=-010000-01-01T00:00:00Z&to=-010000-06-01T00:00:00Z`, 400, "VALIDATION_ERROR");
  // The session is checked before parameters.
  await expect(`/scopes/${ids.scope}/analytics/posts?limit=abc`, 401, "UNAUTHENTICATED", "");
});

async function send(path: string, body: unknown, sessionCookie = cookie): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: { cookie: sessionCookie, origin: "https://irl.example", "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("post observations keep times, reasons and what a correction replaced, at the replay boundary", async () => {
  type Item = { snapshotId: string; gapBefore: boolean; observedAt: string; metrics: Record<string, { value: string | null; reason: string | null; display: string | null }>; correction: { replaced: Record<string, { value: string | null }> } | null };
  const later = await get(`/scopes/${ids.scope}/posts/${ids.B}/observations?asOf=2026-11-16T00:00:00.000Z&knowledgeCutoffAt=2026-11-16T00:00:00.000Z`);
  assert.equal(later.status, 200);
  const items = later.body.items as Item[];
  const last = items.at(-1)!;
  assert.deepEqual([items.length, last.snapshotId, last.metrics.likes!.value, last.correction!.replaced.likes!.value], [2, ids.B13, "250", "205"]);
  // Hand-entered observations have no cadence. Collected ones do: hourly in the first day, so for post A 1 h to 3 h
  // is exactly twice the target (no gap) and 3 h to 6 h is more (a gap).
  assert.deepEqual(items.map((item) => item.gapBefore), [false, false]);
  const a = await get(`/scopes/${ids.scope}/posts/${ids.A}/observations?${A_QUERY}`);
  assert.deepEqual((a.body.items as Item[]).map((item) => item.gapBefore), [false, false, true]);
  assert.deepEqual(last.metrics.impressions, { value: null, reason: "APPROXIMATE", display: "1.2K" });
  assert.deepEqual([...items].sort((a, b) => a.observedAt.localeCompare(b.observedAt)), items);
  // Before the correction was learned the original is the effective one, with nothing marked corrected.
  const before = await get(`/scopes/${ids.scope}/posts/${ids.B}/observations?asOf=2026-11-16T00:00:00.000Z&knowledgeCutoffAt=2026-11-15T23:00:00.000Z`);
  assert.deepEqual([(before.body.items as Item[]).at(-1)!.metrics.likes!.value, (before.body.items as Item[]).at(-1)!.correction], ["205", null]);
  assert.equal((await get(`/scopes/${ids.scope}/posts/${ids.B}/observations`, strangerCookie)).status, 403);
  assert.equal((await get(`/scopes/${ids.otherScope}/posts/${ids.B}/observations`, strangerCookie)).status, 404);
  assert.equal((await get(`/scopes/${ids.scope}/posts/${ids.B}/observations`, "")).status, 401);
});

test("manual entry stores blanks as missing, refuses outsiders alike, and reports a reused name", async () => {
  const accountId = ((await get(`/scopes/${ids.scope}/accounts`)).body as unknown as Array<{ accountId: string; displayHandle: string }>).find((item) => item.displayHandle === "golden-manual")!.accountId;
  const publishedAt = new Date(Date.now() - 6 * H).toISOString();
  const made = await send(`/scopes/${ids.scope}/accounts/${accountId}/posts`, { dedupKey: "typed-by-hand", publishedAt });
  assert.equal(made.status, 201);
  assert.equal((await send(`/scopes/${ids.scope}/accounts/${accountId}/posts`, { dedupKey: "typed-by-hand", publishedAt })).status, 409);
  const path = `/scopes/${ids.scope}/posts/${made.body.postId as string}/observations`;
  const observedAt = new Date(Date.now() - 2 * H).toISOString();
  assert.equal((await send(path, { observedAt, observationKey: "one", likes: "12", replies: "", impressions: "1.2k" })).status, 201);
  const [item] = (await get(path)).body.items as Array<{ metrics: Record<string, unknown> }>;
  assert.deepEqual([item!.metrics.likes, item!.metrics.replies, item!.metrics.impressions], [{ value: "12", reason: null, display: null }, { value: null, reason: "NOT_ENTERED", display: null }, { value: null, reason: "APPROXIMATE", display: "1.2K" }]);
  assert.equal((await send(path, { observedAt, observationKey: "two" })).status, 400);
  assert.equal((await send(path, { observedAt, observationKey: "two", likes: "-1" })).status, 400);
  // An outsider cannot tell a real post id from an invented one.
  const probe = { observedAt, observationKey: "probe", likes: "1" };
  assert.deepEqual(await send(path, probe, strangerCookie), await send(`/scopes/${ids.scope}/posts/${randomUUID()}/observations`, probe, strangerCookie));
  assert.equal((await send(path, probe, strangerCookie)).status, 403);
});

test("collection status says when a source cannot collect here", async () => {
  const { body } = await get(`/scopes/${ids.scope}/collection-status`);
  // Production's registry holds no `x-v2` adapter, so the bound source is off rather than failing.
  assert.deepEqual((body.accounts as Array<{ source: unknown }>)[0]!.source, { state: "DISABLED", provides: [], missing: [], postCountsWith: "POST_METRICS" });
});

test("an export names its scope in the body and file name, and is refused outside it", async () => {
  const response = await fetch(`${base}/scopes/${ids.scope}/export`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition") ?? "", new RegExp(`^attachment; filename="irl-export-${ids.scope}-\\d{4}-\\d{2}-\\d{2}\\.json"$`));
  const body = await response.json() as { scopeId: string; posts: Array<{ postId: string }> };
  const stored = await pool.query<{ id: string }>("SELECT id FROM posts WHERE scope_id = $1", [ids.scope]);
  assert.equal(body.scopeId, ids.scope);
  assert.deepEqual(body.posts.map((post) => post.postId).sort(), stored.rows.map((row) => row.id).sort());
  assert.equal((await get(`/scopes/${ids.scope}/export`, strangerCookie)).status, 403);
  assert.equal((await get(`/scopes/${ids.scope}/export`, "")).status, 401);
  // Another workspace's invitation id is not confirmed or denied to an outsider.
  const revoke = await send(`/workspaces/${ids.scope}/invites/${randomUUID()}/revoke`, {}, strangerCookie);
  assert.deepEqual([revoke.status, revoke.body.code], [403, "FORBIDDEN_SCOPE"]);
});

test("CSV downloads carry the scope in the file name and only its rows, with missing values empty", async () => {
  for (const file of ["posts", "readings"] as const) {
    const response = await fetch(`${base}/scopes/${ids.scope}/export/${file}.csv`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.match(response.headers.get("content-disposition") ?? "", new RegExp(`^attachment; filename="irl-${file}-${ids.scope}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`));
    const lines = (await response.text()).trim().split("\r\n");
    const table = file === "posts" ? "posts" : "post_snapshots";
    const stored = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table} WHERE scope_id = $1`, [ids.scope]);
    assert.equal(lines.length - 1, stored.rows[0]!.count);
    assert.equal(lines.join().includes("4242"), false);
    // D has likes above 2^53 and nothing else: the other counts are empty, not 0.
    if (file === "posts") {
      const header = lines[0]!.split(","), row = lines.find((line) => line.startsWith(`"${ids.D}"`))!.split(",");
      assert.deepEqual(["likes", "replies", "reposts", "impressions"].map((name) => row[header.indexOf(name)]), ["9007199254740995", "", "", ""]);
    }
  }
});
