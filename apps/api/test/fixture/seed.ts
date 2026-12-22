import { randomUUID } from "node:crypto";
import type pg from "pg";
import { bootstrapPersonalScope, createWorkspace } from "@ca/identity";

/**
 * Browser-journey data. Every value is invented and every time is relative to `now`, so the default ranges have
 * content on any day. The states are the point: normal, stale, held, reconnect, source off, cold start,
 * approximate, corrected, undated, missing and measured zero.
 */
const H = 3_600_000;
const PEOPLE = ["alice", "bo", "cleo", "dana"] as const;
export type Person = (typeof PEOPLE)[number];
export interface FixtureIds { users: Record<string, string>; scopes: Record<string, string>; accounts: Record<string, string>; posts: Record<string, string>; snapshots: Record<string, string> }

/** The target cadence: hourly for a day, every 4 h for a week, daily for a month, then weekly. */
const CADENCE = [...Array.from({ length: 24 }, (_, index) => index + 1), ...Array.from({ length: 36 }, (_, index) => 28 + index * 4), ...Array.from({ length: 23 }, (_, index) => 192 + index * 24), 888, 1056];

type Value = string | { approx: string } | { missing: string };
type Metrics = Partial<Record<"impressions" | "likes" | "replies" | "reposts", Value>>;
interface Account { id: string; scopeId: string; official: string; manual: string; run: string }

function encode(metrics: Record<string, Value | undefined>): { metadata: string; columns: Record<string, string | null>; approximate: boolean } {
  const metadata: Record<string, unknown> = {};
  const columns: Record<string, string | null> = {};
  let approximate = false;
  for (const [name, value] of Object.entries(metrics)) {
    if (value === undefined) continue;
    if (typeof value === "string") { metadata[name] = { availability: "PRESENT", quality: "EXACT", value }; columns[name] = value; }
    else if ("approx" in value) { metadata[name] = { availability: "PRESENT", quality: "APPROXIMATE", display: value.approx }; approximate = true; }
    else metadata[name] = { availability: value.missing, quality: "EXACT" };
  }
  return { metadata: JSON.stringify(metadata), columns, approximate };
}

export async function seedFixture(pool: pg.Pool, now: Date): Promise<FixtureIds> {
  const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * H);
  const cutoff = at(100 * 24);
  const ids: FixtureIds = { users: {}, scopes: {}, accounts: {}, posts: {}, snapshots: {} };
  // A fixed sequence, so two seeds at the same `now` hold the same numbers.
  let state = 20261222;
  const random = () => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return state / 0x7fffffff; };

  for (const person of PEOPLE) {
    const made = await bootstrapPersonalScope(pool, { issuer: "https://accounts.google.com", subject: `fixture-${person}`, email: `${person}@example.com`, hostedDomain: "example.com", nonce: "fixture" });
    ids.users[person] = made.userId;
    ids.scopes[`${person}Personal`] = made.personalScopeId;
  }
  ids.scopes.northwind = (await createWorkspace(pool, { ownerUserId: ids.users.alice!, name: "Northwind Studio" })).scopeId;
  ids.scopes.harbor = (await createWorkspace(pool, { ownerUserId: ids.users.alice!, name: "Harbor Labs" })).scopeId;
  ids.scopes.blank = (await createWorkspace(pool, { ownerUserId: ids.users.alice!, name: "Blank Room" })).scopeId;
  for (const [scope, person, role] of [["northwind", "bo", "ADMIN"], ["northwind", "cleo", "MEMBER"], ["northwind", "dana", "MEMBER"], ["harbor", "cleo", "ADMIN"]] as const) {
    await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [ids.scopes[scope], ids.users[person], role]);
  }

  async function account(key: string, scopeId: string, handle: string, status: string, options: { adapter?: string; holdUntil?: Date } = {}): Promise<Account> {
    const id = randomUUID(), official = randomUUID(), manual = randomUUID(), run = randomUUID();
    const verified = status !== "MANUAL_ONLY";
    const profile = verified ? randomUUID() : null;
    if (profile) await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x', $2, 'user', $3)", [profile, `fixture-${id}`, cutoff]);
    await pool.query(
      "INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, identity_status, connection_status, eligible_posts_since, created_at, collection_not_before) VALUES ($1, $2, $3, 'x', $4, $5, $6, $7, $9, $8)",
      [id, scopeId, profile, handle, verified ? "VERIFIED" : "UNVERIFIED", status, cutoff, options.holdUntil ?? null, new Date(cutoff.getTime() + Object.keys(ids.accounts).length * 1000)],
    );
    const live = verified && status !== "DISCONNECTED";
    await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status, superseded_at) VALUES ($1, $2, $3, 'OFFICIAL_API', $4, 'fixture-read-complete', $5, $6)", [official, scopeId, id, options.adapter ?? "fixture-1", live ? "ACTIVE" : "SUPERSEDED", live ? null : cutoff]);
    await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'MANUAL', 'manual-1', 'manual-1', 'ACTIVE')", [manual, scopeId, id]);
    await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'FIXTURE_HISTORY', $4, 1, 'FAILED', $5)", [run, scopeId, id, `history-${id}`, cutoff]);
    // Not a real token: the bytes cannot be opened, and no fixture path tries to.
    if (live) await pool.query("INSERT INTO credentials (id, scope_id, account_id, binding_id, access_ciphertext, encryption_key_version, envelope_version, credential_version) VALUES ($1, $2, $3, $4, $5, 'fixture', 2, 1)", [randomUUID(), scopeId, id, official, Buffer.from("fixture")]);
    ids.accounts[key] = id;
    return { id, scopeId, official, manual, run };
  }

  async function post(key: string, owner: Account, publishedAt: Date | null, manualKey?: string): Promise<string> {
    const id = randomUUID();
    await pool.query("INSERT INTO posts (id, scope_id, account_id, external_post_id, manual_dedup_key, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [id, owner.scopeId, owner.id, manualKey ? null : `1${String(Object.keys(ids.posts).length).padStart(9, "0")}`, manualKey ?? null, publishedAt, publishedAt ?? at(20 * 24), manualKey ? "MANUAL" : "OFFICIAL_API"]);
    ids.posts[key] = id;
    return id;
  }

  async function snap(owner: Account, postId: string, observedAt: Date, metrics: Metrics, extra: { manual?: boolean; supersedes?: string; collectedAt?: Date } = {}): Promise<string> {
    const id = randomUUID();
    const { metadata, columns, approximate } = encode(metrics);
    await pool.query(
      `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, impressions, likes, replies, reposts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', $10, $11, $12, 'observation-manual-stub-v1', $13, $14::jsonb, $15, $16, $17, $18, $19)`,
      [id, owner.scopeId, owner.id, postId, extra.manual ? owner.manual : owner.official, owner.run, `fixture-${id}`, observedAt, extra.collectedAt ?? observedAt, extra.manual ? "MANUAL" : "OFFICIAL_API", extra.manual ? "SELF_REPORTED" : "API_VERIFIED", extra.manual ? "manual" : "fixture-1",
        approximate ? "APPROXIMATE" : "EXACT", metadata, extra.supersedes ?? null, columns.impressions ?? null, columns.likes ?? null, columns.replies ?? null, columns.reposts ?? null],
    );
    return id;
  }

  async function followers(owner: Account, observedAt: Date, value: Value): Promise<void> {
    const { metadata, columns } = encode({ followers: value });
    await pool.query(
      `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', 'fixture-1', 'observation-manual-stub-v1', 'EXACT', $8::jsonb, $9)`,
      [randomUUID(), owner.scopeId, owner.id, owner.official, owner.run, `fixture-followers-${randomUUID()}`, observedAt, metadata, columns.followers ?? null],
    );
  }

  /** Growth that slows with age, observed at uneven ages until `until`. */
  async function growth(owner: Account, postId: string, publishedAt: Date, size: number, until: Date, ages = CADENCE): Promise<void> {
    for (const age of ages) {
      const observed = new Date(publishedAt.getTime() + age * H + Math.floor(random() * 14) * 60_000);
      if (observed > until) return;
      const share = 1 - Math.exp(-age / 30);
      const impressions = Math.round(size * share * (0.99 + 0.02 * share));
      const likes = Math.round(impressions * 0.031);
      const expired = age > 30 * 24;
      await snap(owner, postId, observed, { impressions: expired ? { missing: "WINDOW_EXPIRED" } : String(impressions), likes: String(likes), replies: String(Math.round(likes * 0.14)), reposts: String(Math.round(likes * 0.09)) });
    }
  }

  async function health(owner: Account, input: { attempt: number; success: number; state: "SUCCEEDED" | "FAILED"; reason?: string; next: number }): Promise<void> {
    for (const purpose of ["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS"]) {
      const run = (state: string, hoursAgo: number, reason: string | null) => pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, started_at, finished_at, purpose, failure_reason) VALUES ($1, $2, $3, 'SCHEDULED', $4, 1, $5, $6, $7, $8, $9)", [randomUUID(), owner.scopeId, owner.id, randomUUID(), state, at(hoursAgo + 0.01), at(hoursAgo), purpose, reason]);
      await run("SUCCEEDED", input.success, null);
      if (input.state === "FAILED") await run("FAILED", input.attempt, input.reason ?? "TRANSIENT");
      await pool.query("INSERT INTO collection_schedules (account_id, scope_id, purpose, next_run_at, last_planned_at) VALUES ($1, $2, $3, $4, $5)", [owner.id, owner.scopeId, purpose, at(-input.next), at(input.attempt)]);
    }
  }

  const { northwind, harbor } = ids.scopes as { northwind: string; harbor: string };

  // Normal: an account with a full history. Forty posts give the newest ones a same-age baseline.
  const main = await account("northwind", northwind, "northwind", "ACTIVE");
  for (let index = 0; index < 40; index += 1) {
    const published = at(8 + index * 27 + Math.floor(random() * 6));
    await growth(main, await post(`northwind${index}`, main, published), published, 5200 + Math.floor(random() * 9000), at(0.5));
  }
  // One failed read at 9 h and an eight-hour pause after 12 h: the chart must show both, and no zero.
  const gapped = at(52);
  ids.posts.gap = await post("gap", main, gapped);
  for (const [age, value] of [[1, "12"], [2, "24"], [3, "36"], [4, "46"], [5, "55"], [6, "62"], [7, "69"], [8, "75"], [9, { missing: "FETCH_ERROR" }], [10, "88"], [11, "94"], [12, "100"], [20, "148"], [21, "151"], [22, "154"], [23, "157"], [24, "160"], [28, "166"], [32, "172"], [36, "178"], [40, "182"], [44, "186"], [48, "190"]] as Array<[number, Value]>) {
    await snap(main, ids.posts.gap, new Date(gapped.getTime() + age * H), { impressions: typeof value === "string" ? String(Number(value) * 33) : value, likes: value, replies: typeof value === "string" ? "4" : value, reposts: typeof value === "string" ? "3" : value });
  }
  for (let hours = 44 * 24; hours >= 1; hours -= 6) {
    if (hours > 20 * 24 && hours < 23 * 24) continue; // nothing was observed for three days
    const grown = 18_240 + Math.round((44 * 24 - hours) * 1.9 + 60 * Math.sin(hours / 40));
    await followers(main, at(hours), hours > 9 * 24 && hours < 9.3 * 24 ? { missing: "FETCH_ERROR" } : String(grown));
  }
  await health(main, { attempt: 0.5, success: 0.5, state: "SUCCEEDED", next: 1.5 });

  // Stale: collection has failed for days and the provider asked for a pause.
  const stale = await account("labs", northwind, "northwind_labs", "ACTIVE", { holdUntil: at(-2) });
  for (let index = 0; index < 5; index += 1) {
    const published = at(5 * 24 + 10 + index * 40);
    await growth(stale, await post(`labs${index}`, stale, published), published, 1800 + index * 400, at(5 * 24));
  }
  for (let hours = 14 * 24; hours >= 5 * 24; hours -= 12) await followers(stale, at(hours), String(3100 + Math.round((14 * 24 - hours) / 6)));
  await health(stale, { attempt: 3, success: 5 * 24, state: "FAILED", reason: "THROTTLE", next: -2 });

  // Manual: cold start, approximate, corrected, undated, missing and measured zero.
  const manual = await account("fieldNotes", northwind, "field_notes", "MANUAL_ONLY");
  const cold = await post("cold", manual, at(5), "launch-teaser");
  await snap(manual, cold, at(3), { likes: "14", impressions: "420" }, { manual: true });
  const approx = await post("approximate", manual, at(4 * 24), "behind-the-scenes");
  await snap(manual, approx, at(4 * 24 - 2), { likes: "310", impressions: { approx: "9.8K" } }, { manual: true });
  await snap(manual, approx, at(3 * 24), { likes: { approx: "1.2K" }, impressions: { approx: "31K" } }, { manual: true });
  ids.snapshots.approximate = await snap(manual, approx, at(2 * 24), { likes: "1490", impressions: "40210", replies: "52", reposts: "38" }, { manual: true });
  const corrected = await post("corrected", manual, at(6 * 24), "press-quote");
  await snap(manual, corrected, at(6 * 24 - 3), { likes: "100", replies: "9", reposts: "4", impressions: "3000" }, { manual: true });
  ids.snapshots.wrong = await snap(manual, corrected, at(5 * 24), { likes: "2050", replies: "21", reposts: "11", impressions: "7400" }, { manual: true });
  ids.snapshots.right = await snap(manual, corrected, at(5 * 24), { likes: "205", replies: "21", reposts: "11", impressions: "7400" }, { manual: true, supersedes: ids.snapshots.wrong, collectedAt: at(4 * 24) });
  await snap(manual, corrected, at(2 * 24), { likes: "260", replies: "24", reposts: "13", impressions: "9100" }, { manual: true });
  await pool.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state, finished_at) VALUES ($1, $2, $3, 'MANUAL', 'fixture-manual', 1, 'SUCCEEDED', $4)", [randomUUID(), northwind, manual.id, at(3)]);
  const zero = await post("zero", manual, at(30), "quiet-thread");
  await snap(manual, zero, at(26), { likes: "0", replies: "0", reposts: "0", impressions: "0" }, { manual: true });
  await post("undated", manual, null, "no-date-recorded");
  await post("unobserved", manual, at(12), "nothing-observed-yet");

  const reauth = await account("press", northwind, "northwind_press", "REAUTH_REQUIRED");
  const old = at(9 * 24);
  await growth(reauth, await post("press0", reauth, old), old, 2400, at(7 * 24));
  await followers(reauth, at(9 * 24), "902");
  await health(reauth, { attempt: 6.9 * 24, success: 7 * 24, state: "FAILED", reason: "PERMISSION", next: 6 * 24 });
  await account("sourceOff", northwind, "northwind_beta", "ACTIVE", { adapter: "x-oauth-pkce-v1" });
  const ended = await account("archive", northwind, "northwind_archive", "DISCONNECTED");
  const past = at(20 * 24);
  await growth(ended, await post("archive0", ended, past), past, 3100, at(12 * 24));

  // Harbor Labs: another tenant with a refreshable account and no refresh allowance.
  const harborLive = await account("harbor", harbor, "harborlabs", "ACTIVE");
  const harborPost = at(2 * 24);
  await growth(harborLive, await post("harbor0", harborLive, harborPost), harborPost, 700, at(1));
  await followers(harborLive, at(48), "77");
  await followers(harborLive, at(4), "81");
  await health(harborLive, { attempt: 1, success: 1, state: "SUCCEEDED", next: 2 });

  // Personal records with known ids: a colleague must never reach them.
  for (const person of ["alice", "cleo"] as const) {
    const own = await account(`${person}Private`, ids.scopes[`${person}Personal`]!, `${person}_private`, "MANUAL_ONLY");
    const secret = await post(`${person}Private`, own, at(30), `${person}-private-draft`);
    await snap(own, secret, at(28), { likes: "7", impressions: "123" }, { manual: true });
    await snap(own, secret, at(4), { likes: "19", impressions: "456" }, { manual: true });
    ids.snapshots[`${person}Report`] = randomUUID();
    await pool.query(
      `INSERT INTO analysis_reports (id, scope_id, subject_type, subject_id, requested_by_user_id, facts_schema_version, algorithm_version, evidence_snapshot_ids, as_of, knowledge_cutoff_at, template_version, input_hash, state, validated_output, usage)
       VALUES ($1, $2, 'post', $3, $4, 'fixture', 'fixture', '[]'::jsonb, $5, $5, 'fixture', 'fixture', 'READY', $6::jsonb, '{}'::jsonb)`,
      [ids.snapshots[`${person}Report`], own.scopeId, secret, ids.users[person], now, JSON.stringify({ title: `${person} private report` })],
    );
  }

  // A person who types counts in: nothing was read before the last 90 days, one count is rounded, one post is above
  // 2^53, and names and handles are longer than a phone is wide.
  const typed = await account("danaMakes", ids.scopes.danaPersonal!, "dana_makes", "MANUAL_ONLY");
  const entered = async (key: string, name: string, days: number, readings: Array<[number, Metrics]>) => {
    const id = await post(key, typed, at(days * 24), name);
    for (const [ago, metrics] of readings) await snap(typed, id, at(ago * 24), metrics, { manual: true });
    return id;
  };
  await entered("danaTeapot", "Teapot glaze test", 20, [[19, { likes: "100", replies: "4", reposts: "2", impressions: "2000" }], [12, { likes: "160", replies: "9", reposts: "5", impressions: "4100" }], [2, { likes: "240", replies: "12", reposts: "8", impressions: "6500" }]]);
  await entered("danaKiln", "Kiln opening", 12, [[11, { likes: "40", impressions: "900" }], [3, { likes: { approx: "1.2K" }, impressions: "21000" }]]);
  await entered("danaMug", "Mug handles, step by step", 6, [[5, { likes: "30", replies: "1", reposts: "0", impressions: "700" }], [1, { likes: "75", replies: "6", reposts: "3", impressions: "1500" }]]);
  await entered("danaHuge", `A very long name ${"x".repeat(120)}`, 4, [[3, { likes: "1000000000000000000" }], [1, { likes: "1000000000000000500" }]]);
  await account("danaLong", ids.scopes.danaPersonal!, "averyveryverylongunbrokenhandle_".repeat(4), "MANUAL_ONLY");

  // Harbor Labs has no refresh allowance and no AI limit; everyone else shares the installation's.
  const policy = (scopeId: string | null, refresh: number, ai: boolean) => pool.query(
    `INSERT INTO usage_policies (id, scope_id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version) VALUES ($1, $2, '[]', '15 minutes', $3, 1000, $4, $5, $6, $7, 'fixture-price-1', 1)`,
    [randomUUID(), scopeId, refresh, ...(ai ? [100, 10_000_000, 5, 100_000_000] : [0, 0, 0, 0])]);
  await policy(null, 100, true);
  await policy(harbor, 0, false);
  await pool.query("INSERT INTO ai_rate_cards (id, provider, model, version, currency, input_micros_per_million_tokens, output_micros_per_million_tokens, valid_until) VALUES ($1, 'claude', 'fixture-model', 'fixture-price-1', 'USD', 1000000, 5000000, '2999-01-01T00:00:00Z')", [randomUUID()]);
  await pool.query("INSERT INTO provider_allowances (id, provider, funding, total_units, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', 1000, 'fixture-pricing-1', 'OPERATOR')", [randomUUID()]);
  return ids;
}
