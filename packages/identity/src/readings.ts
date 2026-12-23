import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError, POST_COUNTERS, countersFor, isPostCounter, supportsMetric } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { CLOCK_SKEW_MS, comparableAges, metricColumns, parseInstant, readCounts, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";
import { inEffect } from "./in-effect.js";

// Decision 0025: readings entered by hand, their corrections and withdrawals. Nothing stored is ever changed: a
// correction or withdrawal is a new row that supersedes the old one, so earlier reports can still be replayed.

const SCHEMA = "observation-manual-stub-v1";
const EARLIEST = Date.UTC(2000, 0, 1);
export const QUICK_UPDATE_POSTS = 50;

export const hashed = (parts: unknown[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const refuse = (reason: string, more: Record<string, unknown> = {}): never => { throw new ContractError("VALIDATION_ERROR", { reason, ...more }); };

export interface PlacedTime { observedAt: Date; /** What was asked for, before a fast clock was allowed for. */ requestedAt: Date }

/** A reading time as it is stored. Up to a minute ahead is a fast clock, and counts as the moment it arrived. */
export function readingTime(raw: string, now: Date): PlacedTime {
  const requestedAt = parseInstant(raw);
  if (!requestedAt || requestedAt.getTime() < EARLIEST) return refuse("INVALID_TIME");
  if (requestedAt.getTime() > now.getTime() + CLOCK_SKEW_MS) return refuse("FUTURE_READING");
  return { requestedAt, observedAt: requestedAt.getTime() > now.getTime() ? now : requestedAt };
}
/** The same request sent again, even when a fast clock was allowed for the first time. */
const sameTime = (stored: { observed_at: Date; collected_at: Date }, asked: PlacedTime): boolean => {
  const ahead = asked.requestedAt.getTime() - stored.observed_at.getTime();
  return ahead === 0 || (ahead > 0 && ahead <= CLOCK_SKEW_MS && stored.observed_at.getTime() === stored.collected_at.getTime());
};

/** The account's open source for entries of this kind; made the first time. The caller holds the account's lock. */
export async function manualBinding(client: pg.PoolClient, scopeId: string, accountId: string, sourceKind: "MANUAL" | "IMPORT", version = "manual-1"): Promise<string> {
  const binding = await client.query<{ id: string }>(
    "SELECT id FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = $3 AND superseded_at IS NULL ORDER BY created_at, id LIMIT 1",
    [accountId, scopeId, sourceKind],
  );
  if (binding.rows[0]) return binding.rows[0].id;
  const id = randomUUID();
  await client.query(
    `INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
     VALUES ($1, $2, $3, $4, $5, $5, 'ACTIVE')`,
    [id, scopeId, accountId, sourceKind, version],
  );
  return id;
}

async function entryRun(client: pg.PoolClient, input: { scopeId: string; accountId: string; actorUserId: string; trigger: "MANUAL" | "CORRECTION"; key: string }): Promise<string> {
  const runId = randomUUID();
  const run = await client.query(
    `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, 'SUCCEEDED', clock_timestamp()) ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
    [runId, input.scopeId, input.accountId, input.trigger, input.actorUserId, input.key],
  );
  if (run.rowCount !== 1) throw new ContractError("CONFLICT");
  return runId;
}

interface NewReading { scopeId: string; accountId: string; bindingId: string; runId: string; key: string; observedAt: Date; collectedAt: Date; metrics: MetricDraft[]; supersedes?: string | null; withdrawn?: boolean }
const qualityOf = (metrics: MetricDraft[]) => metrics.some((metric) => metric.availability === "PRESENT" && metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT";

/** Stores one self-reported post reading. Null when the key is already used. */
export async function insertPostReading(client: pg.PoolClient, input: NewReading & { postId: string; sourceKind: "MANUAL" | "IMPORT"; sourceVersion: string }): Promise<string | null> {
  const { columns, metadata } = metricColumns(input.metrics, "manual", "post");
  const id = randomUUID();
  const values = [id, input.scopeId, input.accountId, input.postId, input.bindingId, input.runId, input.key, input.observedAt, input.collectedAt, input.sourceKind, input.sourceVersion, SCHEMA,
    qualityOf(input.metrics), JSON.stringify(metadata), input.supersedes ?? null, input.withdrawn ?? false];
  const inserted = await client.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, source_kind, source_version, metric_schema_version,
                                 quality, metric_metadata, supersedes_snapshot_id, withdrawn, measurement_kind, trust, ${POST_COUNTERS.join(", ")})
     VALUES (${values.map((_, index) => `$${index + 1}`).join(", ")}, 'LIFETIME', 'SELF_REPORTED', ${POST_COUNTERS.map((_, index) => `$${values.length + index + 1}`).join(", ")})
     ON CONFLICT (observation_key) DO NOTHING`,
    [...values, ...POST_COUNTERS.map((name) => columns[name] ?? null)],
  );
  return inserted.rowCount === 1 ? id : null;
}

async function insertFollowerReading(client: pg.PoolClient, input: NewReading): Promise<string | null> {
  const { columns, metadata } = metricColumns(input.metrics, "manual", "account");
  const id = randomUUID();
  const inserted = await client.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
                                    metric_schema_version, quality, metric_metadata, followers, supersedes_snapshot_id, withdrawn)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'POINT_IN_TIME', 'MANUAL', 'SELF_REPORTED', 'manual', $9, $10, $11::jsonb, $12, $13, $14)
     ON CONFLICT (observation_key) DO NOTHING`,
    [id, input.scopeId, input.accountId, input.bindingId, input.runId, input.key, input.observedAt, input.collectedAt, SCHEMA, qualityOf(input.metrics), JSON.stringify(metadata), columns.followers ?? null, input.supersedes ?? null, input.withdrawn ?? false],
  );
  return inserted.rowCount === 1 ? id : null;
}

type Metadata = Record<string, { availability: MetricDraft["availability"]; quality: MetricDraft["quality"]; value?: string; display?: string }>;
interface StoredRow { id: string; observed_at: Date; collected_at: Date; metric_metadata: Metadata; source_kind: string; trust: string; withdrawn: boolean; supersedes_snapshot_id: string | null; superseded: boolean }
type Table = "post_snapshots" | "account_snapshots";
const STORED = (table: Table) => `id, observed_at, collected_at, metric_metadata, source_kind::text, trust::text, withdrawn, supersedes_snapshot_id, EXISTS (SELECT 1 FROM ${table} later WHERE later.supersedes_snapshot_id = ${table}.id) AS superseded`;

/** The self-reported reading that counts at this moment, if any. A second one there would contradict it. */
export async function readingAt(client: pg.PoolClient, table: Table, scopeId: string, subjectId: string, observedAt: Date): Promise<StoredRow | null> {
  const found = await client.query<StoredRow>(
    `SELECT ${STORED(table)} FROM ${table} WHERE ${table === "post_snapshots" ? "post_id" : "account_id"} = $1 AND scope_id = $2 AND observed_at = $3 AND trust = 'SELF_REPORTED' AND ${inEffect(table)}
     ORDER BY collected_at DESC, id DESC LIMIT 1`,
    [subjectId, scopeId, observedAt],
  );
  return found.rows[0] ?? null;
}

/** The counts of a stored reading as a person would type them again. */
const typed = (metadata: Metadata): Record<string, string> => Object.fromEntries(Object.entries(metadata).flatMap(([name, entry]) => {
  const shown = entry.availability !== "PRESENT" ? undefined : entry.quality === "APPROXIMATE" ? entry.display : entry.value;
  return shown === undefined ? [] : [[name, shown]];
}));
const alreadyThere = (row: StoredRow): ContractError => new ContractError("CONFLICT", { reason: "READING_EXISTS", reading: { snapshotId: row.id, observedAt: row.observed_at.toISOString(), sourceKind: row.source_kind, counts: typed(row.metric_metadata) } });

function assertSupported(platform: string, metrics: MetricDraft[]): void {
  const foreign = metrics.find((metric) => metric.availability === "PRESENT" && (!isPostCounter(metric.name) || !supportsMetric(platform, metric.name)));
  if (foreign) refuse("UNSUPPORTED_COUNT", { metric: foreign.name });
}
function assertCounts(platform: string, metrics: MetricDraft[]): void {
  assertSupported(platform, metrics);
  if (!metrics.some((metric) => metric.availability === "PRESENT")) refuse("NO_COUNTS");
}

export interface EntryPost { id: string; accountId: string; platform: string; publishedAt: Date | null }

export const postReadingKey = (scopeId: string, accountId: string, postId: string, observationKey: string): string => hashed([scopeId, accountId, postId, observationKey]);

/** Adds one reading inside the caller's transaction. The caller authorized the scope and holds the account's lock. */
export async function addReadingWithin(client: pg.PoolClient, input: { actorUserId: string; scopeId: string; post: EntryPost; at: PlacedTime; collectedAt: Date; observationKey: string; metrics: MetricDraft[]; sourceKind?: "MANUAL" | "IMPORT" }): Promise<{ snapshotId: string; created: boolean }> {
  const { scopeId, post, at } = input;
  const sourceKind = input.sourceKind ?? "MANUAL";
  assertCounts(post.platform, input.metrics);
  if (post.publishedAt && at.observedAt < post.publishedAt) refuse("BEFORE_PUBLICATION", { publishedAt: post.publishedAt.toISOString() });
  const { metadata } = metricColumns(input.metrics, "manual", "post");
  const key = postReadingKey(scopeId, post.accountId, post.id, input.observationKey);
  const existing = await client.query<StoredRow>(`SELECT ${STORED("post_snapshots")} FROM post_snapshots WHERE observation_key IN ($1, $4) AND scope_id = $2 AND post_id = $3 AND trust = 'SELF_REPORTED'`, [key, scopeId, post.id, input.observationKey]);
  const same = existing.rows[0];
  if (same) {
    if (!sameTime(same, at) || !isDeepStrictEqual(same.metric_metadata, plain(metadata))) throw new ContractError("CONFLICT");
    return { snapshotId: same.id, created: false };
  }
  const there = await readingAt(client, "post_snapshots", scopeId, post.id, at.observedAt);
  if (there) throw alreadyThere(there);
  const bindingId = await manualBinding(client, scopeId, post.accountId, sourceKind);
  const runId = await entryRun(client, { scopeId, accountId: post.accountId, actorUserId: input.actorUserId, trigger: "MANUAL", key });
  const snapshotId = await insertPostReading(client, { scopeId, accountId: post.accountId, postId: post.id, bindingId, runId, key, observedAt: at.observedAt, collectedAt: input.collectedAt, metrics: input.metrics, sourceKind, sourceVersion: "manual" });
  if (!snapshotId) throw new ContractError("CONFLICT");
  return { snapshotId, created: true };
}

/** Locks the account, so two entries, corrections or edits of one account never run at the same time. */
export async function lockEntryAccount(client: pg.PoolClient, scopeId: string, accountId: string): Promise<{ platform: string }> {
  const found = await client.query<{ platform: string }>("SELECT platform FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE", [accountId, scopeId]);
  if (!found.rows[0]) throw new ContractError("NOT_FOUND");
  return found.rows[0];
}

async function entryPost(client: pg.PoolClient, scopeId: string, postId: string): Promise<EntryPost> {
  const owner = await client.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2", [postId, scopeId]);
  if (!owner.rows[0]) throw new ContractError("NOT_FOUND");
  const accountId = owner.rows[0].account_id;
  const { platform } = await lockEntryAccount(client, scopeId, accountId);
  const post = await client.query<{ published_at: Date | null }>("SELECT published_at FROM posts WHERE id = $1 AND account_id = $2 AND scope_id = $3 AND deletion_state = 'ACTIVE'", [postId, accountId, scopeId]);
  if (!post.rows[0]) throw new ContractError("NOT_FOUND");
  return { id: postId, accountId, platform, publishedAt: post.rows[0].published_at };
}

interface PostEntry { actorUserId: string; scopeId: string; postId: string; observationKey: string; metrics: MetricDraft[] }

export async function addPostReading(pool: pg.Pool, input: PostEntry & { observedAt: string; now?: Date; accountId?: string; sourceKind?: "MANUAL" | "IMPORT" }): Promise<{ snapshotId: string; created: boolean }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const post = await entryPost(client, input.scopeId, input.postId);
    if (input.accountId !== undefined && input.accountId !== post.accountId) throw new ContractError("NOT_FOUND");
    // Taken once the lock is held: entries that waited are not stamped before the ones they waited for.
    const now = input.now ?? new Date();
    return addReadingWithin(client, { ...input, post, at: readingTime(input.observedAt, now), collectedAt: now });
  });
}

/** The reading to revise: self-reported, still counting, and locked. */
async function revisable(client: pg.PoolClient, table: Table, scopeId: string, subjectId: string, snapshotId: string): Promise<StoredRow> {
  const found = await client.query<StoredRow>(`SELECT ${STORED(table)} FROM ${table} WHERE id = $1 AND scope_id = $2 AND ${table === "post_snapshots" ? "post_id" : "account_id"} = $3 FOR UPDATE`, [snapshotId, scopeId, subjectId]);
  const row = found.rows[0];
  if (!row) throw new ContractError("NOT_FOUND");
  if (row.trust !== "SELF_REPORTED") return refuse("NOT_SELF_REPORTED");
  return row;
}
const replaced = () => new ContractError("CONFLICT", { reason: "ALREADY_REVISED" });

/** Values left out keep what the reading has; a blank one becomes missing. */
function revisedMetrics(original: Metadata, changes: MetricDraft[], names: readonly string[]): MetricDraft[] {
  return names.flatMap((name): MetricDraft[] => {
    const change = changes.find((metric) => metric.name === name);
    if (change) return change.availability === "PRESENT" || original[name] ? [change] : [];
    const kept = original[name];
    return kept ? [{ name, availability: kept.availability, quality: kept.quality, ...(kept.value === undefined ? {} : { value: kept.value }), ...(kept.display === undefined ? {} : { display: kept.display }) }] : [];
  });
}

export type RevisionStatus = "CORRECTED" | "UNCHANGED" | "WITHDRAWN";
export interface Revision { snapshotId: string; replacedSnapshotId: string | null; status: RevisionStatus; created: boolean }
type Change = { kind: "CORRECT"; observationKey: string; metrics: MetricDraft[] } | { kind: "WITHDRAW" };

/** One path for posts and followers: find, check, write a superseding row, record who did it. The caller holds the account's lock. */
async function revise(client: pg.PoolClient, input: { table: Table; actorUserId: string; scopeId: string; accountId: string; subjectId: string; snapshotId: string; change: Change; now: Date; names: readonly string[]; check(metrics: MetricDraft[]): void }): Promise<Revision> {
  const { table, scopeId, accountId, subjectId, change } = input;
  const original = await revisable(client, table, scopeId, subjectId, input.snapshotId);
  if (original.superseded || original.withdrawn) {
    // The same request again gives the same answer; a different one lost the race.
    const next = await client.query<StoredRow & { observation_key: string }>(`SELECT ${STORED(table)}, observation_key FROM ${table} WHERE supersedes_snapshot_id = $1 AND scope_id = $2`, [original.id, scopeId]);
    const row = next.rows[0];
    if (change.kind === "WITHDRAW" && row?.withdrawn) return { snapshotId: row.id, replacedSnapshotId: original.id, status: "WITHDRAWN", created: false };
    if (change.kind === "CORRECT" && row && !row.withdrawn && row.observation_key === hashed(["correction", scopeId, accountId, subjectId, original.id, change.observationKey])) {
      const wanted = metricColumns(revisedMetrics(original.metric_metadata, change.metrics, input.names), "manual", table === "post_snapshots" ? "post" : "account").metadata;
      if (isDeepStrictEqual(row.metric_metadata, plain(wanted))) return { snapshotId: row.id, replacedSnapshotId: original.id, status: "CORRECTED", created: false };
    }
    throw replaced();
  }
  const metrics = change.kind === "WITHDRAW" ? [] : revisedMetrics(original.metric_metadata, change.metrics, input.names);
  if (change.kind === "CORRECT") {
    input.check(metrics);
    if (isDeepStrictEqual(typed(original.metric_metadata), typed(plain(metricColumns(metrics, "manual", table === "post_snapshots" ? "post" : "account").metadata) as Metadata))) return { snapshotId: original.id, replacedSnapshotId: null, status: "UNCHANGED", created: false };
  }
  const key = change.kind === "WITHDRAW" ? hashed(["withdrawal", scopeId, accountId, subjectId, original.id]) : hashed(["correction", scopeId, accountId, subjectId, original.id, change.observationKey]);
  const reading = {
    scopeId, accountId, key, metrics, observedAt: original.observed_at, supersedes: original.id, withdrawn: change.kind === "WITHDRAW",
    // Never learned before the reading it replaces, whatever the clock says now.
    collectedAt: new Date(Math.max(input.now.getTime(), original.collected_at.getTime())),
    bindingId: await manualBinding(client, scopeId, accountId, "MANUAL"),
    runId: await entryRun(client, { scopeId, accountId, actorUserId: input.actorUserId, trigger: "CORRECTION", key }),
  };
  const id = table === "post_snapshots" ? await insertPostReading(client, { ...reading, postId: subjectId, sourceKind: "MANUAL", sourceVersion: "manual" }) : await insertFollowerReading(client, reading);
  if (!id) throw new ContractError("CONFLICT");
  await insertAuditEvent(client, { scopeId, actorUserId: input.actorUserId, action: `${table === "post_snapshots" ? "reading" : "follower_reading"}.${change.kind === "WITHDRAW" ? "withdraw" : "correct"}`, targetIds: [subjectId, original.id, id], operationId: randomUUID() });
  return { snapshotId: id, replacedSnapshotId: original.id, status: change.kind === "WITHDRAW" ? "WITHDRAWN" : "CORRECTED", created: true };
}

async function revisePost(pool: pg.Pool, input: { actorUserId: string; scopeId: string; postId: string; snapshotId: string; now?: Date }, change: Change): Promise<Revision> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const post = await entryPost(client, input.scopeId, input.postId);
    if (change.kind === "CORRECT") assertSupported(post.platform, change.metrics);
    return revise(client, { ...input, table: "post_snapshots", accountId: post.accountId, subjectId: post.id, change, now: input.now ?? new Date(), names: countersFor(post.platform), check: (metrics) => assertCounts(post.platform, metrics) });
  });
}

/** Replaces the counts of a self-reported reading. Its time stays: a wrong time is withdrawn and entered again. */
export const correctPostReading = (pool: pg.Pool, input: PostEntry & { snapshotId: string; now?: Date }): Promise<Revision> => revisePost(pool, input, { kind: "CORRECT", observationKey: input.observationKey, metrics: input.metrics });
/** Takes back a reading that should not have been entered. Both rows stay; neither counts from now on. */
export const withdrawPostReading = (pool: pg.Pool, input: { actorUserId: string; scopeId: string; postId: string; snapshotId: string; now?: Date }): Promise<Revision> => revisePost(pool, input, { kind: "WITHDRAW" });

const assertFollowers = (metrics: MetricDraft[]): void => { if (metrics.length !== 1 || metrics[0]!.name !== "followers" || metrics[0]!.availability !== "PRESENT") refuse("NO_COUNTS"); };
interface FollowerEntry { actorUserId: string; scopeId: string; accountId: string; observationKey: string; metrics: MetricDraft[]; now?: Date }

export async function addFollowerReading(pool: pg.Pool, input: FollowerEntry & { observedAt: string }): Promise<{ snapshotId: string; created: boolean }> {
  assertFollowers(input.metrics);
  return withTransaction(pool, async (client) => {
    const { scopeId, accountId } = input;
    await authorize(client, input.actorUserId, scopeId, "import_metrics");
    await lockEntryAccount(client, scopeId, accountId);
    const now = input.now ?? new Date();
    const at = readingTime(input.observedAt, now);
    const key = hashed(["followers", scopeId, accountId, input.observationKey]);
    const existing = await client.query<StoredRow>(`SELECT ${STORED("account_snapshots")} FROM account_snapshots WHERE observation_key = $1 AND account_id = $2 AND scope_id = $3`, [key, accountId, scopeId]);
    const same = existing.rows[0];
    if (same) {
      if (!sameTime(same, at) || !isDeepStrictEqual(same.metric_metadata, plain(metricColumns(input.metrics, "manual", "account").metadata))) throw new ContractError("CONFLICT");
      return { snapshotId: same.id, created: false };
    }
    const there = await readingAt(client, "account_snapshots", scopeId, accountId, at.observedAt);
    if (there) throw alreadyThere(there);
    const bindingId = await manualBinding(client, scopeId, accountId, "MANUAL");
    const runId = await entryRun(client, { scopeId, accountId, actorUserId: input.actorUserId, trigger: "MANUAL", key });
    const snapshotId = await insertFollowerReading(client, { scopeId, accountId, bindingId, runId, key, observedAt: at.observedAt, collectedAt: now, metrics: input.metrics });
    if (!snapshotId) throw new ContractError("CONFLICT");
    return { snapshotId, created: true };
  });
}

async function reviseFollowers(pool: pg.Pool, input: { actorUserId: string; scopeId: string; accountId: string; snapshotId: string; now?: Date }, change: Change): Promise<Revision> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    await lockEntryAccount(client, input.scopeId, input.accountId);
    return revise(client, { ...input, table: "account_snapshots", subjectId: input.accountId, change, now: input.now ?? new Date(), names: ["followers"], check: assertFollowers });
  });
}
export const correctFollowerReading = (pool: pg.Pool, input: FollowerEntry & { snapshotId: string }): Promise<Revision> => reviseFollowers(pool, input, { kind: "CORRECT", observationKey: input.observationKey, metrics: input.metrics });
export const withdrawFollowerReading = (pool: pg.Pool, input: { actorUserId: string; scopeId: string; accountId: string; snapshotId: string; now?: Date }): Promise<Revision> => reviseFollowers(pool, input, { kind: "WITHDRAW" });

export interface QuickUpdatePost {
  postId: string; name: string | null; externalPostId: string | null; publishedAt: string | null;
  latest: { snapshotId: string; observedAt: string; counts: Record<string, string> } | null;
  /** Readings worth taking at an age other posts can be compared at. Empty without a publication time. */
  comparable: Array<{ ageHours: number; state: "DONE" | "UPCOMING" | "DUE" | "MISSED"; opensAt: string; closesAt: string }>;
  due: boolean;
}

/** An account's newest posts with their latest reading, the ones due for a comparable reading first. */
export async function listQuickUpdate(pool: pg.Pool, input: { actorUserId: string; scopeId: string; accountId: string; now?: Date }): Promise<{ accountId: string; platform: string; counters: string[]; total: number; posts: QuickUpdatePost[] }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const account = await client.query<{ platform: string }>("SELECT platform FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (!account.rows[0]) throw new ContractError("NOT_FOUND");
    const now = input.now ?? new Date();
    const rows = await client.query<{ id: string; manual_dedup_key: string | null; external_post_id: string | null; published_at: Date | null; total: number; readings: Array<{ id: string; at: string; metadata: Metadata }> }>(
      `SELECT newest.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'at', s.observed_at, 'metadata', s.metric_metadata) ORDER BY s.observed_at, s.collected_at, s.id) FROM post_snapshots s
         WHERE s.post_id = newest.id AND s.scope_id = $1 AND ${inEffect("post_snapshots", "s")}
           AND jsonb_path_exists(s.metric_metadata, '$.*.availability ? (@ == "PRESENT")')), '[]'::jsonb) AS readings
       FROM (SELECT id, manual_dedup_key, external_post_id, published_at, count(*) OVER ()::int AS total FROM posts WHERE scope_id = $1 AND account_id = $2 AND deletion_state = 'ACTIVE'
             ORDER BY COALESCE(published_at, discovered_at) DESC, id DESC LIMIT ${QUICK_UPDATE_POSTS}) newest`,
      [input.scopeId, input.accountId],
    );
    const posts = rows.rows.map((row): QuickUpdatePost => {
      const latest = row.readings.at(-1);
      const ages = row.published_at ? comparableAges(row.published_at, row.readings.map((reading) => new Date(reading.at)), now) : [];
      return {
        postId: row.id, name: row.manual_dedup_key, externalPostId: row.external_post_id, publishedAt: row.published_at?.toISOString() ?? null,
        latest: latest ? { snapshotId: latest.id, observedAt: new Date(latest.at).toISOString(), counts: typed(latest.metadata) } : null,
        comparable: ages.map((age) => ({ ageHours: age.ageHours, state: age.state, opensAt: age.opensAt.toISOString(), closesAt: age.closesAt.toISOString() })),
        due: ages.some((age) => age.state === "DUE"),
      };
    });
    const { platform } = account.rows[0];
    return { accountId: input.accountId, platform, counters: countersFor(platform), total: rows.rows[0]?.total ?? 0, posts: [...posts.filter((post) => post.due), ...posts.filter((post) => !post.due)] };
  });
}

export interface RowProblem { postId: string; reason: string; [name: string]: unknown }

/** Many posts at one time, all or nothing: with any refused row nothing is stored, and every refused row is named. */
export async function saveQuickUpdate(pool: pg.Pool, input: { actorUserId: string; scopeId: string; accountId: string; observedAt: string; observationKey: string; posts: Array<{ postId: string; values: Record<string, unknown> }>; now?: Date }): Promise<{ observedAt: string; stored: number; alreadyStored: number; readings: Array<{ postId: string; snapshotId: string; created: boolean }> }> {
  const rows = input.posts.map((row) => ({ ...row, values: Object.fromEntries(Object.entries(row.values).filter(([, value]) => typeof value !== "string" || value.trim() !== "")) })).filter((row) => Object.keys(row.values).length > 0);
  if (rows.length > QUICK_UPDATE_POSTS || new Set(rows.map((row) => row.postId)).size !== rows.length) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const { platform } = await lockEntryAccount(client, input.scopeId, input.accountId);
    if (rows.length === 0) refuse("NO_COUNTS");
    const now = input.now ?? new Date();
    const at = readingTime(input.observedAt, now);
    const found = await client.query<{ id: string; published_at: Date | null }>("SELECT id, published_at FROM posts WHERE scope_id = $1 AND account_id = $2 AND deletion_state = 'ACTIVE' AND id = ANY($3::uuid[])", [input.scopeId, input.accountId, rows.map((row) => row.postId)]);
    const published = new Map(found.rows.map((post) => [post.id, post.published_at]));
    const problems: RowProblem[] = [];
    const readings: Array<{ postId: string; snapshotId: string; created: boolean }> = [];
    for (const row of rows) {
      try {
        if (!published.has(row.postId)) throw new ContractError("NOT_FOUND");
        const post: EntryPost = { id: row.postId, accountId: input.accountId, platform, publishedAt: published.get(row.postId)! };
        readings.push({ postId: row.postId, ...await addReadingWithin(client, { actorUserId: input.actorUserId, scopeId: input.scopeId, post, at, collectedAt: now, observationKey: input.observationKey, metrics: readCounts(row.values) }) });
      } catch (error) {
        // Only refusals made before anything was written; a database error ends the whole update.
        if (!(error instanceof ContractError)) throw error;
        problems.push({ postId: row.postId, ...error.details, reason: error.details?.reason ?? error.code });
      }
    }
    if (problems.length > 0) refuse("ROWS_REFUSED", { rows: problems });
    return { observedAt: at.observedAt.toISOString(), stored: readings.filter((reading) => reading.created).length, alreadyStored: readings.filter((reading) => !reading.created).length, readings };
  });
}

/**
 * Copies the follower counts that count on a spare hand-made account to the account that owns the same profile. The
 * originals stay where they are, with their corrections. A time the owning account has its own typed count for is
 * left out, because two at one moment would contradict each other. The caller holds both accounts' locks.
 */
export async function copyFollowerReadings(client: pg.PoolClient, input: { scopeId: string; from: string; to: string; runId: string; reviewId: string }): Promise<{ importedFollowers: number; followersLeft: number }> {
  const { scopeId } = input;
  const rows = await client.query<{ id: string; source_kind: "MANUAL" | "IMPORT"; observed_at: Date }>(`SELECT id, source_kind::text, observed_at FROM account_snapshots WHERE account_id = $1 AND scope_id = $2 AND trust = 'SELF_REPORTED' AND ${inEffect("account_snapshots")} ORDER BY observed_at, id`, [input.from, scopeId]);
  let importedFollowers = 0;
  for (const row of rows.rows) {
    if (await readingAt(client, "account_snapshots", scopeId, input.to, row.observed_at)) continue;
    await client.query(
      `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, provider_measured_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers, following, total_posts)
       SELECT $1, scope_id, $2, $3, $4, $5, observed_at, collected_at, provider_measured_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers, following, total_posts FROM account_snapshots WHERE id = $6`,
      [randomUUID(), input.to, await manualBinding(client, scopeId, input.to, row.source_kind), input.runId, hashed(["review-followers", input.reviewId, row.id]), row.id],
    );
    importedFollowers += 1;
  }
  return { importedFollowers, followersLeft: rows.rows.length - importedFollowers };
}
