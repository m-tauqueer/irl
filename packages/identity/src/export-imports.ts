import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { cleanText, metricColumns, readExportFile, type ExportFormat, type ExportPost, type ParsedExport, type RowSkip } from "@ca/domain";
import { authorize } from "./access.js";

// Uploading the file a platform gives to a creator (decision 0027): recognise it, confirm when it was downloaded, review
// a preview, then one atomic commit. Everything stored is IMPORT and SELF_REPORTED. A post number from a file is a claim.

const PREVIEW_TTL_MS = 60 * 60 * 1000;
const SHOWN = 50;
const MAX_TEXT = 4000;
/** The counts of each format that can be stored today. A format without an entry is recognised but not imported yet. */
const STORED: Partial<Record<ExportFormat, readonly string[]>> = { "x-content-csv-v1": ["likes", "replies", "reposts", "impressions"] };

export type ExportRowSkip = RowSkip | "BEFORE_TRACKING" | "POST_REMOVED" | "NO_PUBLICATION_TIME" | "PUBLISHED_AFTER_READING" | "DIFFERENT_VALUE" | "OTHER_ACCOUNT";
type RefusalReason = "WRONG_PLATFORM" | "NO_HANDLE" | "WRONG_ACCOUNT" | "NOT_AVAILABLE_YET" | "READING_IN_FUTURE" | "READING_BEFORE_POST" | "OTHER_READING_TIME";

/** The file is readable but may not be imported this way. `found` is untrusted text; `at` is an ISO instant. */
export class ExportImportRefusal extends Error {
  constructor(readonly reason: RefusalReason, readonly found: string | null = null, readonly at: string | null = null) {
    super(`The import was refused: ${reason}`);
    this.name = "ExportImportRefusal";
  }
}

interface StagedPost { row: number; id: string; url: string; publishedAt: string; text: string | null; counts: Record<string, string | null> }
interface SkipGroup { reason: ExportRowSkip; count: number; rows: Array<{ row: number; column?: string; stored?: string; file?: string }> }
interface Summary { total: number; newPosts: number; readings: number; alreadyStored: number; withMissingValues: number; skippedRows: number; skipped: SkipGroup[]; readAt: string }

export interface ExportInspection {
  format: ExportFormat;
  platform: ParsedExport["platform"];
  total: number;
  posts: number;
  handles: string[];
  oldestPostAt: string | null;
  newestPostAt: string | null;
  startingWithMention: number;
  ignoredColumns: string[];
  followers: ParsedExport["followers"];
  /** False: the file was understood, but its counts cannot be stored yet. */
  importable: boolean;
}

export interface ExportPreview {
  importId: string;
  format: ExportFormat;
  expiresAt: string;
  /** Posts published before this are left out. */
  trackingSince: string;
  summary: Summary;
  sample: Array<{ row: number; name: string; publishedAt: string; isNew: boolean; counts: Record<string, string | null> }>;
}

export interface ExportCommitResult { importId: string; runId: string; newPosts: number; readings: number; alreadyStored: number }

interface Target { actorUserId: string; scopeId: string; accountId: string }
interface Account { platform: string; display_handle: string | null; eligible_posts_since: Date }

/** `@Name`, `name` and `https://x.com/name` are the same account name. */
function accountName(value: string | null): string | null {
  const name = (value ?? "").trim().toLowerCase().replace(/^(?:https?:\/\/)?(?:www\.)?(?:x|twitter|instagram|linkedin)\.com\/(?:in\/)?/, "").replace(/^@/, "").replace(/[/?#].*$/, "");
  return name === "" ? null : name;
}

async function loadAccount(client: pg.PoolClient, input: Target, lock = false): Promise<Account> {
  await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
  const account = await client.query<Account>(`SELECT platform, display_handle, eligible_posts_since FROM scope_accounts WHERE id = $1 AND scope_id = $2${lock ? " FOR UPDATE" : ""}`, [input.accountId, input.scopeId]);
  if (!account.rows[0]) throw new ContractError("NOT_FOUND");
  return account.rows[0];
}

/** FR-022: the profile in the file must be the chosen account. A different name is refused, never accepted by a click. */
function assertAccount(file: ParsedExport, account: Account): void {
  if (file.platform !== account.platform) throw new ExportImportRefusal("WRONG_PLATFORM", file.platform);
  if (file.handles.length === 0) return;
  const name = accountName(account.display_handle);
  if (!name) throw new ExportImportRefusal("NO_HANDLE", file.handles.slice(0, 5).join(", "));
  // An Instagram file can cover every account of a business; other rows are then left out. An X file covers one account.
  if (!file.handles.includes(name) || (file.platform !== "instagram" && file.handles.length > 1)) throw new ExportImportRefusal("WRONG_ACCOUNT", file.handles.slice(0, 5).join(", "));
}

/** Checks access and the account before an upload is read. */
export async function assertExportTarget(pool: pg.Pool, input: Target): Promise<void> {
  const { platform } = await withTransaction(pool, (client) => loadAccount(client, input));
  if (!["x", "instagram", "linkedin"].includes(platform)) throw new ExportImportRefusal("WRONG_PLATFORM", platform);
}

/** Reads the file and says what it is. Nothing is stored. */
export async function inspectExportFile(pool: pg.Pool, input: Target & { bytes: Uint8Array }): Promise<ExportInspection> {
  const account = await withTransaction(pool, (client) => loadAccount(client, input));
  const file = await readExportFile(input.bytes);
  assertAccount(file, account);
  const times = file.posts.map((post) => post.publishedAt).sort();
  return {
    format: file.format, platform: file.platform, total: file.total, posts: file.posts.length, handles: file.handles.slice(0, 20), oldestPostAt: times[0] ?? null, newestPostAt: times.at(-1) ?? null,
    startingWithMention: file.startingWithMention, ignoredColumns: file.ignoredColumns.slice(0, 20).map((name) => cleanText(name, 60)), followers: file.followers, importable: STORED[file.format] !== undefined,
  };
}

const metricsOf = (counts: Record<string, string | null>) => metricColumns(Object.entries(counts).map(([name, value]) => ({ name, availability: value === null ? "NOT_RETURNED" as const : "PRESENT" as const, quality: "EXACT" as const, value })), "manual", "post");
const readingKey = (scopeId: string, accountId: string, postId: string, readAt: Date) => createHash("sha256").update(JSON.stringify(["export", scopeId, accountId, postId, readAt.toISOString()])).digest("hex");

type Outcome = { post: StagedPost; postId: string | null } & ({ kind: "ADD" | "ALREADY" } | { kind: "SKIP"; reason: ExportRowSkip; column?: string; stored?: string; file?: string });

/** Compares staged posts with what is stored now. The preview shows the result; the commit repeats it under the account lock. */
async function compare(client: pg.PoolClient, input: { scopeId: string; accountId: string; cutoff: Date; readAt: Date }, staged: StagedPost[]): Promise<Outcome[]> {
  const ids = staged.map((post) => post.id);
  // Only this account's posts can match. An official number wins; a stated number or link counts only while there is none.
  const found = await client.query<{ id: string; key: string; published_at: Date | null; deletion_state: string }>(
    `SELECT DISTINCT ON (key) id, key, published_at, deletion_state FROM (
       SELECT id, published_at, deletion_state, discovered_at,
              COALESCE(external_post_id, reported_post_id, substring(canonical_url from '^https://(?:x|twitter)\\.com/[^/]+/status/([0-9]+)')) AS key,
              CASE WHEN external_post_id IS NOT NULL THEN 1 WHEN reported_post_id IS NOT NULL THEN 2 ELSE 3 END AS rank
       FROM posts WHERE scope_id = $1 AND account_id = $2) known
     WHERE key IN (SELECT unnest($3::text[])) ORDER BY key, rank, discovered_at, id`,
    [input.scopeId, input.accountId, ids],
  );
  const byKey = new Map(found.rows.map((row) => [row.key, row]));
  const postIds = found.rows.map((row) => row.id);
  const readings = await client.query<{ post_id: string; observation_key: string; metric_metadata: Record<string, { availability?: string; quality?: string; value?: string }>; superseded: boolean }>(
    `SELECT post_id, observation_key, metric_metadata, EXISTS (SELECT 1 FROM post_snapshots later WHERE later.supersedes_snapshot_id = post_snapshots.id) AS superseded
     FROM post_snapshots WHERE scope_id = $1 AND post_id = ANY($2::uuid[]) AND observed_at = $3 AND trust = 'SELF_REPORTED'`,
    [input.scopeId, postIds, input.readAt],
  );
  const byPost = new Map<string, typeof readings.rows>();
  for (const reading of readings.rows) byPost.set(reading.post_id, [...(byPost.get(reading.post_id) ?? []), reading]);
  return staged.map((post): Outcome => {
    const match = byKey.get(post.id);
    const skip = (reason: ExportRowSkip, extra: { column?: string; stored?: string; file?: string } = {}): Outcome => ({ post, postId: match?.id ?? null, kind: "SKIP", reason, ...extra });
    if (Date.parse(post.publishedAt) < input.cutoff.getTime()) return skip("BEFORE_TRACKING");
    if (!match) return { post, postId: null, kind: "ADD" };
    if (match.deletion_state !== "ACTIVE") return skip("POST_REMOVED");
    if (!match.published_at) return skip("NO_PUBLICATION_TIME");
    if (match.published_at.getTime() > input.readAt.getTime()) return skip("PUBLISHED_AFTER_READING");
    const metadata = JSON.parse(JSON.stringify(metricsOf(post.counts).metadata)) as unknown;
    const stored = byPost.get(match.id) ?? [];
    // The same file again, even if someone corrected the reading since.
    if (stored.some((reading) => reading.observation_key === readingKey(input.scopeId, input.accountId, match.id, input.readAt) && isDeepStrictEqual(reading.metric_metadata, metadata))) return { post, postId: match.id, kind: "ALREADY" };
    for (const reading of stored) {
      if (reading.superseded) continue;
      for (const [name, value] of Object.entries(post.counts)) {
        const other = reading.metric_metadata[name];
        if (value !== null && other?.availability === "PRESENT" && other.quality === "EXACT" && other.value !== value) return skip("DIFFERENT_VALUE", { column: name, stored: other.value ?? "", file: value });
      }
    }
    // An own reading with other gaps at this instant: one of the two files is not what it claims to be.
    if (stored.some((reading) => reading.observation_key === readingKey(input.scopeId, input.accountId, match.id, input.readAt))) return skip("DIFFERENT_VALUE");
    return { post, postId: match.id, kind: "ADD" };
  });
}

/** A readable name that is the same on every import: the first words and the end of the post number. */
function postNames(post: StagedPost): string[] {
  const words = post.text ? cleanText(post.text, 70) : "";
  return words ? [`${words} · ${post.id.slice(-6)}`, `${words} · ${post.id}`] : [`Post ${post.id}`];
}

function grouped(skips: Array<{ row: number; reason: ExportRowSkip; column?: string; stored?: string; file?: string }>): SkipGroup[] {
  const groups = new Map<ExportRowSkip, SkipGroup>();
  for (const { reason, ...row } of skips.sort((a, b) => a.row - b.row)) {
    const group = groups.get(reason) ?? { reason, count: 0, rows: [] };
    group.count += 1;
    if (group.rows.length < SHOWN) group.rows.push(row);
    groups.set(reason, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

async function otherReadingTime(client: pg.PoolClient, input: { scopeId: string; accountId: string; hash: string; readAt: string }): Promise<void> {
  const earlier = await client.query<{ read_at: string }>(
    "SELECT summary ->> 'readAt' AS read_at FROM import_batches WHERE scope_id = $1 AND account_id = $2 AND content_hash = $3 AND state = 'COMMITTED' AND summary ? 'readAt' ORDER BY committed_at LIMIT 1",
    [input.scopeId, input.accountId, input.hash],
  );
  // One file is one reading. A second time for it would invent a measurement that was never made.
  if (earlier.rows[0] && earlier.rows[0].read_at !== input.readAt) throw new ExportImportRefusal("OTHER_READING_TIME", null, earlier.rows[0].read_at);
}

/** Works out what an import would add at the confirmed download time, and keeps that for one hour. */
export async function previewExportImport(pool: pg.Pool, input: Target & { bytes: Uint8Array; readAt: Date; now?: Date }): Promise<ExportPreview> {
  if (Number.isNaN(input.readAt.getTime())) throw new ContractError("VALIDATION_ERROR");
  await assertExportTarget(pool, input);
  const file = await readExportFile(input.bytes);
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const readAt = input.readAt.toISOString();
  return withTransaction(pool, async (client) => {
    const account = await loadAccount(client, input);
    assertAccount(file, account);
    const names = STORED[file.format];
    if (!names) throw new ExportImportRefusal("NOT_AVAILABLE_YET", file.format);
    const now = input.now ?? new Date();
    if (input.readAt.getTime() > now.getTime()) throw new ExportImportRefusal("READING_IN_FUTURE");
    const newest = file.posts.reduce((latest, post) => post.publishedAt > latest ? post.publishedAt : latest, "");
    if (newest > readAt) throw new ExportImportRefusal("READING_BEFORE_POST", null, newest);
    await otherReadingTime(client, { ...input, hash, readAt });
    const own = file.posts.filter((post) => post.handle === null || post.handle === accountName(account.display_handle));
    const staged = own.map((post: ExportPost): StagedPost => ({
      row: post.row, id: post.platformPostId, url: post.url, publishedAt: post.publishedAt, text: post.text === null ? null : Array.from(post.text).slice(0, MAX_TEXT).join(""),
      counts: Object.fromEntries(names.map((name) => [name, post.counts[name] ?? null])),
    }));
    const outcomes = await compare(client, { scopeId: input.scopeId, accountId: input.accountId, cutoff: account.eligible_posts_since, readAt: input.readAt }, staged);
    const additions = outcomes.filter((outcome) => outcome.kind === "ADD");
    const others = file.posts.filter((post) => post.handle !== null && post.handle !== accountName(account.display_handle)).map((post) => ({ row: post.row, reason: "OTHER_ACCOUNT" as const }));
    const skips = [...file.skipped, ...others, ...outcomes.flatMap((outcome) => outcome.kind === "SKIP" ? [{ row: outcome.post.row, reason: outcome.reason, ...(outcome.column ? { column: outcome.column } : {}), ...(outcome.stored !== undefined ? { stored: outcome.stored, file: outcome.file! } : {}) }] : [])];
    const summary: Summary = {
      total: file.total, newPosts: additions.filter((outcome) => outcome.postId === null).length, readings: additions.length, alreadyStored: outcomes.filter((outcome) => outcome.kind === "ALREADY").length,
      withMissingValues: additions.filter((outcome) => Object.values(outcome.post.counts).includes(null)).length, skippedRows: skips.length, skipped: grouped(skips), readAt,
    };
    // One open preview per person and account, so repeated tries do not pile up copies of the file.
    await client.query("DELETE FROM import_batches WHERE scope_id = $1 AND state = 'PREVIEWED' AND (expires_at <= $2 OR (account_id = $3 AND requested_by_user_id = $4 AND format_version = $5))", [input.scopeId, now, input.accountId, input.actorUserId, file.format]);
    const importId = randomUUID();
    const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
    await client.query(
      `INSERT INTO import_batches (id, scope_id, account_id, format_version, content_hash, requested_by_user_id, state, rows, summary, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PREVIEWED', $7::jsonb, $8::jsonb, $9, $10)`,
      // `excluded` is what the commit of irl's own CSV reads first, so that route refuses this batch cleanly.
      [importId, input.scopeId, input.accountId, file.format, hash, input.actorUserId, JSON.stringify(additions.map((outcome) => outcome.post)), JSON.stringify({ ...summary, excluded: [] }), now, expiresAt],
    );
    return {
      importId, format: file.format, expiresAt: expiresAt.toISOString(), trackingSince: account.eligible_posts_since.toISOString(), summary,
      sample: additions.slice(0, SHOWN).map(({ post, postId }) => ({ row: post.row, name: postNames(post)[0]!, publishedAt: post.publishedAt, isNew: postId === null, counts: post.counts })),
    };
  });
}

/** Stores exactly the reviewed preview in one transaction, or nothing. Repeating a commit returns its first result. */
export async function commitExportImport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; importId: string; expectedReadings: number; expectedPosts: number; acceptSkipped: boolean; now?: Date }): Promise<ExportCommitResult> {
  try {
    return await withTransaction(pool, async (client) => {
      await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
      const batch = await client.query<{ account_id: string; format_version: string; content_hash: string; state: string; rows: StagedPost[]; summary: Summary; result: ExportCommitResult | null; expires_at: Date }>(
        "SELECT account_id, format_version, content_hash, state, rows, summary, result, expires_at FROM import_batches WHERE id = $1 AND scope_id = $2 FOR UPDATE",
        [input.importId, input.scopeId],
      );
      const stored = batch.rows[0];
      if (!stored || !(stored.format_version in STORED)) throw new ContractError("NOT_FOUND");
      if (stored.state === "COMMITTED" && stored.result) return stored.result;
      const now = input.now ?? new Date();
      const { summary, rows, account_id: accountId } = stored;
      if (stored.expires_at.getTime() <= now.getTime() || input.expectedReadings !== summary.readings || input.expectedPosts !== summary.newPosts) throw new ContractError("CONFLICT");
      if (rows.length === 0 || (summary.skippedRows > 0 && !input.acceptSkipped)) throw new ContractError("IMPORT_INVALID");
      const account = await loadAccount(client, { actorUserId: input.actorUserId, scopeId: input.scopeId, accountId }, true);
      const readAt = new Date(summary.readAt);
      await otherReadingTime(client, { scopeId: input.scopeId, accountId, hash: stored.content_hash, readAt: summary.readAt });
      const outcomes = await compare(client, { scopeId: input.scopeId, accountId, cutoff: account.eligible_posts_since, readAt }, rows);
      // Something changed since the preview so that a reviewed row no longer fits: nothing is stored.
      if (outcomes.some((outcome) => outcome.kind === "SKIP")) throw new ContractError("CONFLICT");
      const additions = outcomes.filter((outcome) => outcome.kind === "ADD");
      const alreadyStored = outcomes.length - additions.length;

      const created = additions.filter((outcome) => outcome.postId === null);
      const wanted = created.flatMap((outcome) => postNames(outcome.post));
      const taken = new Set((await client.query<{ manual_dedup_key: string }>("SELECT manual_dedup_key FROM posts WHERE account_id = $1 AND manual_dedup_key IN (SELECT unnest($2::text[]))", [accountId, wanted])).rows.map((row) => row.manual_dedup_key));
      const newPosts = created.map((outcome) => {
        const name = postNames(outcome.post).find((candidate) => !taken.has(candidate)) ?? null;
        if (name) taken.add(name);
        outcome.postId = randomUUID();
        return { id: outcome.postId, reported: outcome.post.id, name, url: outcome.post.url, published: outcome.post.publishedAt, content: outcome.post.text === null ? {} : { text: outcome.post.text } };
      });
      if (newPosts.length > 0) await client.query(
        `INSERT INTO posts (id, scope_id, account_id, reported_post_id, manual_dedup_key, canonical_url, published_at, discovered_at, content_metadata, metadata_source)
         SELECT id, $1, $2, reported, name, url, published, $3, content, 'IMPORT' FROM jsonb_to_recordset($4::jsonb) AS item(id uuid, reported text, name text, url text, published timestamptz, content jsonb)`,
        [input.scopeId, accountId, now, JSON.stringify(newPosts)],
      );

      const binding = await client.query<{ id: string }>("SELECT id FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'IMPORT' AND superseded_at IS NULL ORDER BY created_at, id LIMIT 1", [accountId, input.scopeId]);
      const bindingId = binding.rows[0]?.id ?? randomUUID();
      if (!binding.rows[0]) await client.query(
        "INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'IMPORT', $4, $4, 'ACTIVE')",
        [bindingId, input.scopeId, accountId, stored.format_version],
      );
      const runId = randomUUID();
      const result: ExportCommitResult = { importId: input.importId, runId, newPosts: newPosts.length, readings: additions.length, alreadyStored };
      await client.query(
        `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at, checkpoints, result_counts)
         SELECT $1, $2, $3, 'IMPORT', $4, $5, generation, 'SUCCEEDED', $6, $6, $7::jsonb, $8::jsonb FROM scope_accounts WHERE id = $3`,
        [runId, input.scopeId, accountId, input.actorUserId, `import:${input.importId}`, now, JSON.stringify({ importId: input.importId, formatVersion: stored.format_version }), JSON.stringify({ inserted: additions.length, newPosts: newPosts.length, alreadyImported: alreadyStored, excluded: summary.skippedRows })],
      );
      const readings = additions.map((outcome) => {
        const metrics = metricsOf(outcome.post.counts);
        return { id: randomUUID(), post: outcome.postId!, key: readingKey(input.scopeId, accountId, outcome.postId!, readAt), metadata: metrics.metadata, likes: metrics.columns.likes ?? null, replies: metrics.columns.replies ?? null, reposts: metrics.columns.reposts ?? null, impressions: metrics.columns.impressions ?? null };
      });
      await client.query(
        `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes, replies, reposts, impressions)
         SELECT id, $1, $2, post, $3, $4, key, $5, $6, 'LIFETIME', 'IMPORT', 'SELF_REPORTED', $7, 'observation-manual-stub-v1', 'EXACT', metadata, likes, replies, reposts, impressions
         FROM jsonb_to_recordset($8::jsonb) AS item(id uuid, post uuid, key text, metadata jsonb, likes bigint, replies bigint, reposts bigint, impressions bigint)`,
        [input.scopeId, accountId, bindingId, runId, readAt, now, stored.format_version, JSON.stringify(readings)],
      );
      await insertAuditEvent(client, { scopeId: input.scopeId, actorUserId: input.actorUserId, action: "import.commit", targetIds: [input.importId, runId], operationId: input.importId });
      await client.query("UPDATE import_batches SET state = 'COMMITTED', committed_at = $2, committed_by_user_id = $3, result = $4::jsonb WHERE id = $1", [input.importId, now, input.actorUserId, JSON.stringify(result)]);
      return result;
    });
  } catch (error) {
    // A name or number taken in the same moment by another entry.
    if ((error as { code?: string }).code === "23505") throw new ContractError("CONFLICT");
    throw error;
  }
}
