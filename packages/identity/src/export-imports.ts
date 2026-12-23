import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError, POST_COUNTERS, supportsMetric, type PostCounter } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { cleanText, earliestPublication, metricColumns, readExportFile, type ExportFormat, type ParsedExport, type RowSkip } from "@ca/domain";
import { authorize } from "./access.js";
import { inEffect } from "./in-effect.js";
import { manualBinding } from "./readings.js";
import { knownPosts, postIndex } from "./reported-posts.js";

// Uploading the file a platform gives to a creator (decision 0027): recognise it, confirm when it was downloaded, review
// a preview, then one atomic commit, which can be undone. Everything stored is IMPORT and SELF_REPORTED. A post number
// from a file is a claim.

const PREVIEW_TTL_MS = 60 * 60 * 1000;
const SHOWN = 50;
const MAX_TEXT = 4000;
const SCHEMA = "observation-manual-stub-v1";
const DAY = 86_400_000;

/** Which count of the file is stored as which counter. What a platform's list does not have stays in the file. */
const STORED: Record<Exclude<ExportFormat, "linkedin-aggregate-xlsx-v1">, Partial<Record<PostCounter, string>>> = {
  // X "Shares" is not reposts, and X has no such counter here.
  "x-content-csv-v1": { impressions: "impressions", likes: "likes", replies: "replies", reposts: "reposts", bookmarks: "bookmarks" },
  "instagram-content-csv-v1": { views: "views", reach: "reach", likes: "likes", replies: "comments", shares: "shares", saves: "saves" },
  "linkedin-post-xlsx-v1": { impressions: "impressions", likes: "reactions", replies: "comments", reposts: "reposts" },
};
const FORMATS: readonly string[] = [...Object.keys(STORED), "linkedin-aggregate-xlsx-v1"];

export type ExportRowSkip = RowSkip | "BEFORE_PLATFORM" | "POST_REMOVED" | "PUBLISHED_AFTER_READING" | "OWN_READING_TOO_EARLY" | "DIFFERENT_VALUE" | "READING_EXISTS" | "WITHDRAWN" | "OTHER_ACCOUNT";
type RefusalReason = "WRONG_PLATFORM" | "NO_HANDLE" | "WRONG_ACCOUNT" | "COMPANY_ACCOUNT" | "READING_IN_FUTURE" | "READING_BEFORE_POST" | "READING_BEFORE_TOTAL" | "OTHER_READING_TIME";

/** The file is readable but may not be imported this way. `found` is untrusted text; `at` is an ISO instant. */
export class ExportImportRefusal extends Error {
  constructor(readonly reason: RefusalReason, readonly found: string | null = null, readonly at: string | null = null) {
    super(`The import was refused: ${reason}`);
    this.name = "ExportImportRefusal";
  }
}

interface StagedPost { row: number; id: string; url: string; publishedAt: string; text: string | null; counts: Record<string, string | null> }
interface StagedFollowers { row: number; followers: string }
interface SkippedRow { row: number; column?: string; stored?: string; file?: string }
interface SkipGroup { reason: ExportRowSkip; count: number; rows: SkippedRow[] }
interface Summary {
  total: number; newPosts: number; readings: number; alreadyStored: number;
  /** Posts typed by hand that the file's links recognised. */
  matchedByLink: number;
  /** Readings of posts from before tracking began here. They are kept by hand and never collected (decision 0028). */
  olderPosts: number;
  /** Also bring back readings that somebody withdrew one by one. */
  restoreWithdrawn: boolean;
  withMissingValues: number; skippedRows: number; skipped: SkipGroup[];
  /** The confirmed download time, which names this upload. */
  readAt: string;
  /** When the counts are recorded as read. The same, except for a follower total that is dated by its day. */
  recordedAt: string;
  /** The file names no account, so the person must say it is this one. */
  accountUnnamed: boolean;
  followers: { date: string; value: string } | null;
}

export interface ExportInspection {
  format: ExportFormat; platform: ParsedExport["platform"]; total: number; posts: number; handles: string[]; oldestPostAt: string | null; newestPostAt: string | null;
  startingWithMention: number; ignoredColumns: string[]; followers: ParsedExport["followers"]; accountUnnamed: boolean;
}
export interface ExportPreview {
  importId: string; format: ExportFormat; expiresAt: string; /** Tracking began for this account then. */ trackingSince: string;
  /** The counters this file fills, in display order. */ counters: PostCounter[]; summary: Summary;
  sample: Array<{ row: number; name: string; publishedAt: string; isNew: boolean; counts: Record<string, string | null> }>;
}
export interface ExportCommitResult { importId: string; runId: string; newPosts: number; readings: number; alreadyStored: number }

interface Target { actorUserId: string; scopeId: string; accountId: string }
interface Account { platform: string; display_handle: string | null; eligible_posts_since: Date }

const hashed = (parts: unknown[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** `@Name`, `name` and `https://x.com/name` are the same account name. */
function accountName(value: string | null): string | null {
  let name = (value ?? "").trim().replace(/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?(?:x|twitter|instagram|linkedin)\.com\/(?:in\/)?/i, "").replace(/^@+/, "").split(/[/?#]/)[0]!;
  try { name = decodeURIComponent(name); } catch { /* Not an encoded name. */ }
  return name === "" ? null : name.normalize("NFC").toLowerCase();
}

async function loadAccount(client: pg.PoolClient, input: Target, lock = false): Promise<Account> {
  await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
  const account = await client.query<Account>(`SELECT platform, display_handle, eligible_posts_since FROM scope_accounts WHERE id = $1 AND scope_id = $2 AND connection_status <> 'DELETING'${lock ? " FOR UPDATE" : ""}`, [input.accountId, input.scopeId]);
  if (!account.rows[0]) throw new ContractError("NOT_FOUND");
  return account.rows[0];
}

/** FR-022: the profile in the file must be the chosen account. A different name is refused, never accepted by a click. */
function assertAccount(file: ParsedExport, account: Account): void {
  if (file.platform !== account.platform) throw new ExportImportRefusal("WRONG_PLATFORM", file.platform);
  if (account.platform === "linkedin" && /(?:^|\/)company\//i.test(account.display_handle ?? "")) throw new ExportImportRefusal("COMPANY_ACCOUNT");
  if (file.handles.length === 0) return;
  const name = accountName(account.display_handle);
  if (!name) throw new ExportImportRefusal("NO_HANDLE", file.handles.slice(0, 5).join(", "));
  // An Instagram file can cover every account of a business; other rows are then left out. An X file covers one account.
  if (!file.handles.some((handle) => accountName(handle) === name) || (file.platform !== "instagram" && file.handles.length > 1)) throw new ExportImportRefusal("WRONG_ACCOUNT", file.handles.slice(0, 5).join(", "));
}
const isUnnamed = (file: ParsedExport): boolean => file.handles.length === 0 && (file.posts.length > 0 || file.followers !== null);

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
    startingWithMention: file.startingWithMention, ignoredColumns: file.ignoredColumns.slice(0, 20).map((name) => cleanText(name, 60)), followers: file.followers, accountUnnamed: isUnnamed(file),
  };
}

const metricsOf = (counts: Record<string, string | null>, kind: "post" | "account" = "post") =>
  metricColumns(Object.entries(counts).map(([name, value]) => ({ name, availability: value === null ? "NOT_RETURNED" as const : "PRESENT" as const, quality: "EXACT" as const, value })), "manual", kind);

interface StoredReading {
  id: string; subject: string; supersedes: string | null; withdrawn: boolean; /** Withdrawn together with its whole import. */ undone: boolean;
  metadata: Record<string, { availability?: string; quality?: string; value?: string; display?: string }>;
}
interface AtMoment {
  /** The reading that counts now, if one does. */
  current: StoredReading | null;
  /** It and what it replaced. */
  chain: StoredReading[];
  /** Readings that somebody took back one by one. Undoing an import is not that: it is made to import again. */
  takenBack: StoredReading[];
}

/** What is known of each post, or of the account, at one moment. */
async function readingsAt(client: pg.PoolClient, table: "post_snapshots" | "account_snapshots", scopeId: string, accountId: string, at: Date): Promise<Map<string, AtMoment>> {
  const rows = (await client.query<StoredReading>(
    `SELECT id, ${table === "post_snapshots" ? "post_id" : "account_id"} AS subject, supersedes_snapshot_id AS supersedes, withdrawn, metric_metadata AS metadata,
            withdrawn AND EXISTS (SELECT 1 FROM collection_runs run WHERE run.id = ${table}.collection_run_id AND run.idempotency_key LIKE 'undo:%') AS undone FROM ${table}
     WHERE scope_id = $1 AND account_id = $2 AND observed_at = $3 AND trust = 'SELF_REPORTED' ORDER BY collected_at, id`, [scopeId, accountId, at])).rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const replaced = new Set(rows.flatMap((row) => row.supersedes ?? []));
  const found = new Map<string, AtMoment>();
  for (const head of rows) {
    if (replaced.has(head.id)) continue;
    const chain: StoredReading[] = [];
    for (let row: StoredReading | undefined = head; row; row = row.supersedes ? byId.get(row.supersedes) : undefined) chain.push(row);
    const moment = found.get(head.subject) ?? { current: null, chain: [], takenBack: [] };
    if (!head.withdrawn) { moment.current = head; moment.chain = chain; } else if (!head.undone) moment.takenBack.push(...chain.slice(1));
    found.set(head.subject, moment);
  }
  return found;
}

type Compared = { kind: "ADD" } | { kind: "ALREADY" } | { kind: "SKIP"; reason: ExportRowSkip; column?: string; stored?: string; file?: string };
/** One reading per moment (decision 0025): the same values are already stored, anything else is left out and named. */
function against(there: AtMoment | undefined, counts: Record<string, string | null>, kind: "post" | "account", restoreWithdrawn: boolean): Compared {
  if (!there) return { kind: "ADD" };
  const metadata = plain(metricsOf(counts, kind).metadata);
  if (!there.current) return !restoreWithdrawn && there.takenBack.some((row) => isDeepStrictEqual(row.metadata, metadata)) ? { kind: "SKIP", reason: "WITHDRAWN" } : { kind: "ADD" };
  // The same file again changes nothing, even when someone has corrected the reading since.
  if (there.chain.some((row) => isDeepStrictEqual(row.metadata, metadata))) return { kind: "ALREADY" };
  for (const [name, value] of Object.entries(counts)) {
    const stored = there.current.metadata[name];
    const shown = stored?.availability === "PRESENT" ? stored.value ?? stored.display : undefined;
    if (value !== null && shown !== undefined && shown !== value) return { kind: "SKIP", reason: "DIFFERENT_VALUE", column: name, stored: shown, file: value };
  }
  return { kind: "SKIP", reason: "READING_EXISTS" };
}

type Outcome = { post: StagedPost; postId: string | null; by: "official" | "stated" | "link" | null; undated: boolean } & Compared;

/** Compares staged posts with what is stored now. The preview shows the result; the commit repeats it under the account lock. */
async function compare(client: pg.PoolClient, input: { scopeId: string; accountId: string; platform: string; readAt: Date; restoreWithdrawn: boolean }, staged: StagedPost[]): Promise<Outcome[]> {
  const find = postIndex(await knownPosts(client, input.scopeId, input.accountId));
  const stored = await readingsAt(client, "post_snapshots", input.scopeId, input.accountId, input.readAt);
  // A post typed without a time takes the file's. Its own readings must then not be older than the post.
  const earliest = new Map((await client.query<{ id: string; at: Date }>(
    `SELECT s.post_id AS id, min(s.observed_at) AS at FROM post_snapshots s JOIN posts ON posts.id = s.post_id AND posts.published_at IS NULL WHERE posts.scope_id = $1 AND posts.account_id = $2 AND ${inEffect("post_snapshots", "s")} GROUP BY s.post_id`, [input.scopeId, input.accountId])).rows.map((row) => [row.id, row.at.getTime()]));
  const taken = new Set<string>();
  return staged.map((post): Outcome => {
    let match = find(post.id, post.url);
    // One stored post answers to one row of the file.
    if (match && taken.has(match.post.id)) match = null;
    if (match) taken.add(match.post.id);
    const base = { post, postId: match?.post.id ?? null, by: match?.by ?? null, undated: match !== null && match.post.publishedAt === null };
    const skip = (reason: ExportRowSkip): Outcome => ({ ...base, kind: "SKIP", reason });
    if (Date.parse(post.publishedAt) < earliestPublication(input.platform).getTime()) return skip("BEFORE_PLATFORM");
    if (!match) return { ...base, kind: "ADD" };
    if (match.post.state !== "ACTIVE") return skip("POST_REMOVED");
    if (match.post.publishedAt && match.post.publishedAt.getTime() > input.readAt.getTime()) return skip("PUBLISHED_AFTER_READING");
    if (base.undated && (earliest.get(match.post.id) ?? Infinity) < Date.parse(post.publishedAt)) return skip("OWN_READING_TOO_EARLY");
    return { ...base, ...against(stored.get(match.post.id), post.counts, "post", input.restoreWithdrawn) };
  });
}

/** A readable name that is the same on every import: the first words and the end of the post number. */
function postNames(post: StagedPost): string[] {
  const words = post.text ? cleanText(post.text, 70) : "";
  const number = post.id.replace(/^urn:li:\w+:/, "");
  return words ? [`${words} · ${number.slice(-6)}`, `${words} · ${number}`] : [`Post ${number}`];
}

function grouped(skips: Array<SkippedRow & { reason: ExportRowSkip }>): SkipGroup[] {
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
    "SELECT summary ->> 'readAt' AS read_at FROM import_batches WHERE scope_id = $1 AND account_id = $2 AND content_hash = $3 AND state = 'COMMITTED' AND undone_at IS NULL AND summary ? 'readAt' ORDER BY committed_at LIMIT 1",
    [input.scopeId, input.accountId, input.hash],
  );
  // One file is one reading. A second time for it would invent a measurement that was never made.
  if (earlier.rows[0] && earlier.rows[0].read_at !== input.readAt) throw new ExportImportRefusal("OTHER_READING_TIME", null, earlier.rows[0].read_at);
}

/**
 * The file dates its follower total with a day and names no hour or zone. The total is recorded at the end of that day
 * in UTC, or at the download when that came first, so it is never recorded later than somebody had it.
 */
function totalReadAt(date: string, readAt: Date): Date {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  // The day begins up to 14 hours before UTC in the easternmost zone. A download before that is impossible.
  if (readAt.getTime() < start - 14 * 3_600_000) throw new ExportImportRefusal("READING_BEFORE_TOTAL", date);
  return new Date(Math.min(start + DAY - 1000, readAt.getTime()));
}

/** Works out what an import would add at the confirmed download time, and keeps that for one hour. */
export async function previewExportImport(pool: pg.Pool, input: Target & { bytes: Uint8Array; readAt: Date; restoreWithdrawn?: boolean; now?: Date }): Promise<ExportPreview> {
  if (Number.isNaN(input.readAt.getTime())) throw new ContractError("VALIDATION_ERROR");
  await assertExportTarget(pool, input);
  const file = await readExportFile(input.bytes);
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const readAt = input.readAt.toISOString();
  return withTransaction(pool, async (client) => {
    const account = await loadAccount(client, input);
    assertAccount(file, account);
    const now = input.now ?? new Date();
    if (input.readAt.getTime() > now.getTime()) throw new ExportImportRefusal("READING_IN_FUTURE");
    const newest = file.posts.reduce((latest, post) => post.publishedAt > latest ? post.publishedAt : latest, "");
    if (newest > readAt) throw new ExportImportRefusal("READING_BEFORE_POST", null, newest);
    await otherReadingTime(client, { ...input, hash, readAt });

    const summary: Summary = { total: file.total, newPosts: 0, readings: 0, alreadyStored: 0, matchedByLink: 0, olderPosts: 0, restoreWithdrawn: input.restoreWithdrawn === true, withMissingValues: 0, skippedRows: 0, skipped: [], readAt, recordedAt: readAt, accountUnnamed: isUnnamed(file), followers: file.followers };
    let rows: Array<StagedPost | StagedFollowers> = [];
    let sample: ExportPreview["sample"] = [];
    let counters: PostCounter[] = [];
    const skips: Array<SkippedRow & { reason: ExportRowSkip }> = [...file.skipped];
    if (file.format === "linkedin-aggregate-xlsx-v1") {
      const at = totalReadAt(file.followers!.date, input.readAt), followers = file.followers!.value;
      summary.recordedAt = at.toISOString();
      const result = against((await readingsAt(client, "account_snapshots", input.scopeId, input.accountId, at)).get(input.accountId), { followers }, "account", summary.restoreWithdrawn);
      if (result.kind === "SKIP") skips.push({ row: 1, reason: result.reason, ...(result.column ? { column: result.column, stored: result.stored!, file: result.file! } : {}) });
      else if (result.kind === "ALREADY") summary.alreadyStored = 1;
      else { rows = [{ row: 1, followers }]; summary.readings = 1; }
    } else {
      const names = STORED[file.format];
      counters = POST_COUNTERS.filter((name) => names[name] !== undefined && supportsMetric(file.platform, name) && file.posts.some((post) => names[name]! in post.counts));
      const own = accountName(account.display_handle);
      const staged: StagedPost[] = [];
      for (const post of file.posts) {
        if (post.handle !== null && accountName(post.handle) !== own) { skips.push({ row: post.row, reason: "OTHER_ACCOUNT" }); continue; }
        const counts = Object.fromEntries(counters.map((name) => [name, post.counts[names[name]!] ?? null]));
        if (Object.values(counts).every((value) => value === null)) { skips.push({ row: post.row, reason: "NO_COUNTS" }); continue; }
        staged.push({ row: post.row, id: post.platformPostId, url: post.url, publishedAt: post.publishedAt, text: post.text === null ? null : Array.from(post.text.slice(0, MAX_TEXT * 2)).slice(0, MAX_TEXT).join(""), counts });
      }
      const outcomes = await compare(client, { scopeId: input.scopeId, accountId: input.accountId, platform: account.platform, readAt: input.readAt, restoreWithdrawn: summary.restoreWithdrawn }, staged);
      const additions = outcomes.filter((outcome) => outcome.kind === "ADD");
      for (const outcome of outcomes) if (outcome.kind === "SKIP") skips.push({ row: outcome.post.row, reason: outcome.reason, ...(outcome.column ? { column: outcome.column, stored: outcome.stored!, file: outcome.file! } : {}) });
      rows = additions.map((outcome) => outcome.post);
      summary.newPosts = additions.filter((outcome) => outcome.postId === null).length;
      summary.readings = additions.length;
      summary.alreadyStored = outcomes.filter((outcome) => outcome.kind === "ALREADY").length;
      summary.matchedByLink = additions.filter((outcome) => outcome.by === "link").length;
      summary.olderPosts = additions.filter((outcome) => Date.parse(outcome.post.publishedAt) < account.eligible_posts_since.getTime()).length;
      summary.withMissingValues = additions.filter((outcome) => Object.values(outcome.post.counts).includes(null)).length;
      sample = additions.slice(0, SHOWN).map(({ post, postId }) => ({ row: post.row, name: postNames(post)[0]!, publishedAt: post.publishedAt, isNew: postId === null, counts: post.counts }));
    }
    summary.skippedRows = skips.length;
    summary.skipped = grouped(skips);

    // One open preview per person and account, so repeated tries do not pile up copies of the file.
    await client.query("DELETE FROM import_batches WHERE scope_id = $1 AND state = 'PREVIEWED' AND (expires_at <= $2 OR (account_id = $3 AND requested_by_user_id = $4 AND format_version = ANY($5)))", [input.scopeId, now, input.accountId, input.actorUserId, FORMATS]);
    const importId = randomUUID();
    const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
    await client.query(
      `INSERT INTO import_batches (id, scope_id, account_id, format_version, content_hash, requested_by_user_id, state, rows, summary, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PREVIEWED', $7::jsonb, $8::jsonb, $9, $10)`,
      // `excluded` is what the commit of irl's own CSV reads first, so that route refuses this batch cleanly.
      [importId, input.scopeId, input.accountId, file.format, hash, input.actorUserId, JSON.stringify(rows), JSON.stringify({ ...summary, excluded: [] }), now, expiresAt],
    );
    return { importId, format: file.format, expiresAt: expiresAt.toISOString(), trackingSince: account.eligible_posts_since.toISOString(), counters, summary, sample };
  });
}

const changed = (): never => { throw new ContractError("CONFLICT"); };

interface CommitInput {
  actorUserId: string; scopeId: string; importId: string; expectedReadings: number; expectedPosts: number; acceptSkipped: boolean;
  /** The person says the file is from this account. Needed when the file names none. */
  confirmAccount?: boolean;
  now?: Date;
}

/** Stores exactly the reviewed preview in one transaction, or nothing. Repeating a commit returns its first result. */
export async function commitExportImport(pool: pg.Pool, input: CommitInput): Promise<ExportCommitResult> {
  try {
    return await withTransaction(pool, async (client) => {
      const { scopeId } = input;
      await authorize(client, input.actorUserId, scopeId, "import_metrics");
      const batch = await client.query<{ account_id: string; format_version: string; content_hash: string; state: string; rows: Array<StagedPost | StagedFollowers>; summary: Summary; result: ExportCommitResult | null; expires_at: Date }>(
        "SELECT account_id, format_version, content_hash, state, rows, summary, result, expires_at FROM import_batches WHERE id = $1 AND scope_id = $2 FOR UPDATE",
        [input.importId, scopeId],
      );
      const stored = batch.rows[0];
      if (!stored || !FORMATS.includes(stored.format_version)) throw new ContractError("NOT_FOUND");
      if (stored.state === "COMMITTED" && stored.result) {
        const { importId, runId, newPosts, readings, alreadyStored } = stored.result;
        return { importId, runId, newPosts, readings, alreadyStored };
      }
      const now = input.now ?? new Date();
      const { summary, rows, account_id: accountId, format_version: format } = stored;
      if (stored.expires_at.getTime() <= now.getTime() || input.expectedReadings !== summary.readings || input.expectedPosts !== summary.newPosts) changed();
      if (rows.length === 0 || (summary.skippedRows > 0 && !input.acceptSkipped) || (summary.accountUnnamed && input.confirmAccount !== true)) throw new ContractError("IMPORT_INVALID");
      const account = await loadAccount(client, { actorUserId: input.actorUserId, scopeId, accountId }, true);
      await otherReadingTime(client, { scopeId, accountId, hash: stored.content_hash, readAt: summary.readAt });
      const bindingId = await manualBinding(client, scopeId, accountId, "IMPORT", format);
      const runId = randomUUID();
      await client.query(
        `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at, checkpoints)
         SELECT $1, $2, $3, 'IMPORT', $4, $5, generation, 'SUCCEEDED', $6, $6, $7::jsonb FROM scope_accounts WHERE id = $3`,
        [runId, scopeId, accountId, input.actorUserId, `import:${input.importId}`, now, JSON.stringify({ importId: input.importId, formatVersion: format })],
      );
      const where: Where = { client, scopeId, accountId, importId: input.importId, bindingId, runId, at: new Date(summary.recordedAt), now, format };
      const counted = format === "linkedin-aggregate-xlsx-v1" ? await storeFollowers(where, (rows[0] as StagedFollowers).followers, summary.restoreWithdrawn) : await storePosts(where, { platform: account.platform, restoreWithdrawn: summary.restoreWithdrawn }, rows as StagedPost[]);
      const result: ExportCommitResult = { importId: input.importId, runId, ...counted };
      await client.query("UPDATE collection_runs SET result_counts = $2::jsonb WHERE id = $1", [runId, JSON.stringify({ inserted: result.readings, newPosts: result.newPosts, alreadyImported: result.alreadyStored, excluded: summary.skippedRows })]);
      await insertAuditEvent(client, { scopeId, actorUserId: input.actorUserId, action: "import.commit", targetIds: [input.importId, runId], operationId: input.importId });
      // The posts hold their text now; the batch keeps no second copy.
      await client.query("UPDATE import_batches SET state = 'COMMITTED', committed_at = $2, committed_by_user_id = $3, result = $4::jsonb, rows = '[]' WHERE id = $1", [input.importId, now, input.actorUserId, JSON.stringify(result)]);
      return result;
    });
  } catch (error) {
    // A name or number taken in the same moment by another entry.
    if ((error as { code?: string }).code === "23505") changed();
    throw error;
  }
}

interface Where { client: pg.PoolClient; scopeId: string; accountId: string; importId: string; bindingId: string; runId: string; at: Date; now: Date; format: string }
type Counted = Pick<ExportCommitResult, "newPosts" | "readings" | "alreadyStored">;

async function storePosts(where: Where, options: { platform: string; restoreWithdrawn: boolean }, rows: StagedPost[]): Promise<Counted> {
  const { client, scopeId, accountId, importId, bindingId, runId, at, now, format } = where;
  const outcomes = await compare(client, { scopeId, accountId, readAt: at, ...options }, rows);
  // Something changed since the preview so that a reviewed row no longer fits: nothing is stored.
  if (outcomes.some((outcome) => outcome.kind === "SKIP")) changed();
  const additions = outcomes.filter((outcome) => outcome.kind === "ADD");
  const created = additions.filter((outcome) => outcome.postId === null);
  const wanted = created.flatMap((outcome) => postNames(outcome.post));
  // A subquery, not `= ANY`: planning a list of thousands of texts took longer than reading them.
  const taken = new Set((await client.query<{ name: string }>("SELECT manual_dedup_key AS name FROM posts WHERE account_id = $1 AND deletion_state = 'ACTIVE' AND manual_dedup_key IN (SELECT unnest($2::text[]))", [accountId, wanted])).rows.map((row) => row.name));
  const posts = created.map((outcome) => {
    const name = postNames(outcome.post).find((candidate) => !taken.has(candidate)) ?? null;
    if (name) taken.add(name);
    outcome.postId = randomUUID();
    return { id: outcome.postId, reported: outcome.post.id, name, url: outcome.post.url, published: outcome.post.publishedAt, content: { importId, ...(outcome.post.text === null ? {} : { text: outcome.post.text }) } };
  });
  if (posts.length > 0) await client.query(
    `INSERT INTO posts (id, scope_id, account_id, reported_post_id, manual_dedup_key, canonical_url, published_at, discovered_at, content_metadata, metadata_source)
     SELECT id, $1, $2, reported, name, url, published, $3, content, 'IMPORT' FROM jsonb_to_recordset($4::jsonb) AS item(id uuid, reported text, name text, url text, published timestamptz, content jsonb)`,
    [scopeId, accountId, now, JSON.stringify(posts)],
  );
  // A post typed by hand and recognised by its link learns its number, and its time when nobody gave one.
  const linked = additions.filter((outcome) => outcome.by === "link" || (outcome.by !== null && outcome.undated)).map((outcome) => ({ id: outcome.postId, reported: outcome.by === "official" ? null : outcome.post.id, published: outcome.post.publishedAt }));
  if (linked.length > 0) await client.query(
    `UPDATE posts SET reported_post_id = COALESCE(posts.reported_post_id, item.reported), published_at = COALESCE(posts.published_at, item.published)
     FROM jsonb_to_recordset($1::jsonb) AS item(id uuid, reported text, published timestamptz) WHERE posts.id = item.id AND posts.account_id = $2`, [JSON.stringify(linked), accountId]);
  const readings = additions.map((outcome) => {
    const { columns, metadata } = metricsOf(outcome.post.counts);
    // The import is part of the key: after an undo the same moment can be stored again.
    return { id: randomUUID(), post: outcome.postId, key: hashed(["export", scopeId, accountId, outcome.postId, at.toISOString(), importId]), metadata, ...columns };
  });
  if (readings.length > 0) await client.query(
    `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, ${POST_COUNTERS.join(", ")})
     SELECT id, $1, $2, post, $3, $4, key, $5, $6, 'LIFETIME', 'IMPORT', 'SELF_REPORTED', $7, '${SCHEMA}', 'EXACT', metadata, ${POST_COUNTERS.join(", ")}
     FROM jsonb_to_recordset($8::jsonb) AS item(id uuid, post uuid, key text, metadata jsonb, ${POST_COUNTERS.map((name) => `${name} bigint`).join(", ")})`,
    [scopeId, accountId, bindingId, runId, at, now, format, JSON.stringify(readings)],
  );
  return { newPosts: posts.length, readings: readings.length, alreadyStored: outcomes.length - additions.length };
}

async function storeFollowers(where: Where, followers: string, restoreWithdrawn: boolean): Promise<Counted> {
  const { client, scopeId, accountId, importId, bindingId, runId, at, now, format } = where;
  const there = against((await readingsAt(client, "account_snapshots", scopeId, accountId, at)).get(accountId), { followers }, "account", restoreWithdrawn);
  if (there.kind === "SKIP") changed();
  if (there.kind === "ALREADY") return { newPosts: 0, readings: 0, alreadyStored: 1 };
  await client.query(
    `INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'POINT_IN_TIME', 'IMPORT', 'SELF_REPORTED', $9, '${SCHEMA}', 'EXACT', $10::jsonb, $11)`,
    [randomUUID(), scopeId, accountId, bindingId, runId, hashed(["export-followers", scopeId, accountId, at.toISOString(), importId]), at, now, format, JSON.stringify(metricsOf({ followers }, "account").metadata), followers],
  );
  return { newPosts: 0, readings: 1, alreadyStored: 0 };
}

export interface ImportRecord { importId: string; accountId: string; format: string; /** Null for irl's own CSV, whose rows have times of their own. */ readAt: string | null; committedAt: string; newPosts: number; readings: number; undoneAt: string | null }

/** The newest stored imports of a scope, of every format. */
export async function listImports(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<ImportRecord[]> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const rows = await client.query<{ id: string; account_id: string; format_version: string; read_at: string | null; committed_at: Date; undone_at: Date | null; result: { newPosts?: number; readings?: number; inserted?: number } }>(
      "SELECT id, account_id, format_version, summary ->> 'readAt' AS read_at, committed_at, undone_at, result FROM import_batches WHERE scope_id = $1 AND state = 'COMMITTED' ORDER BY committed_at DESC, id LIMIT 20", [input.scopeId]);
    return rows.rows.map((row) => ({ importId: row.id, accountId: row.account_id, format: row.format_version, readAt: row.read_at, committedAt: row.committed_at.toISOString(), newPosts: row.result.newPosts ?? 0, readings: row.result.readings ?? row.result.inserted ?? 0, undoneAt: row.undone_at?.toISOString() ?? null }));
  });
}

export interface UndoResult { importId: string; withdrawn: number; removedPosts: number }

/**
 * Takes an import back (decision 0025): every reading it stored is withdrawn, corrections of them included, and a post
 * it created is removed when no reading of it counts any more and no platform has taken it over. Nothing is deleted,
 * so earlier reports can still be replayed. The same file can then be imported with the right time. Safe to repeat.
 */
export async function undoImport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; importId: string; now?: Date }): Promise<UndoResult> {
  return withTransaction(pool, async (client) => {
    const { scopeId, importId } = input;
    await authorize(client, input.actorUserId, scopeId, "import_metrics");
    const batch = await client.query<{ account_id: string; state: string; result: { runId: string; undo?: UndoResult } | null }>("SELECT account_id, state, result FROM import_batches WHERE id = $1 AND scope_id = $2 FOR UPDATE", [importId, scopeId]);
    const stored = batch.rows[0];
    if (!stored || stored.state !== "COMMITTED" || !stored.result) throw new ContractError("NOT_FOUND");
    if (stored.result.undo) return stored.result.undo;
    const accountId = stored.account_id;
    await loadAccount(client, { actorUserId: input.actorUserId, scopeId, accountId }, true);
    const now = input.now ?? new Date();
    const bindingId = await manualBinding(client, scopeId, accountId, "MANUAL");
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at)
       SELECT $1, $2, $3, 'CORRECTION', $4, $5, generation, 'SUCCEEDED', $6, $6 FROM scope_accounts WHERE id = $3`, [runId, scopeId, accountId, input.actorUserId, `undo:${importId}`, now]);
    let withdrawn = 0;
    for (const table of ["post_snapshots", "account_snapshots"] as const) {
      const posts = table === "post_snapshots", subject = posts ? "post_id" : "account_id";
      const heads = await client.query<{ id: string; subject: string }>(
        `WITH RECURSIVE chain AS (
           SELECT id, ${subject} AS subject, withdrawn FROM ${table} WHERE collection_run_id = $1 AND scope_id = $2 AND account_id = $3
           UNION ALL SELECT later.id, later.${subject}, later.withdrawn FROM ${table} later JOIN chain ON later.supersedes_snapshot_id = chain.id)
         SELECT id, subject FROM chain WHERE NOT withdrawn AND NOT EXISTS (SELECT 1 FROM ${table} later WHERE later.supersedes_snapshot_id = chain.id)`, [stored.result.runId, scopeId, accountId]);
      if (heads.rows.length === 0) continue;
      // The same key as withdrawing one reading by hand, so the two can never both happen.
      const rows = heads.rows.map((head) => ({ id: randomUUID(), original: head.id, key: hashed(["withdrawal", scopeId, accountId, head.subject, head.id]) }));
      await client.query(
        `INSERT INTO ${table} (id, scope_id, account_id, ${posts ? "post_id, " : ""}binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, supersedes_snapshot_id, withdrawn)
         SELECT item.id, $1, $2, ${posts ? "original.post_id, " : ""}$3, $4, item.key, original.observed_at, GREATEST($5::timestamptz, original.collected_at), original.measurement_kind, 'MANUAL', 'SELF_REPORTED', 'manual', '${SCHEMA}', 'EXACT', '{}'::jsonb, original.id, true
         FROM jsonb_to_recordset($6::jsonb) AS item(id uuid, original uuid, key text) JOIN ${table} original ON original.id = item.original`,
        [scopeId, accountId, bindingId, runId, now, JSON.stringify(rows)],
      );
      withdrawn += rows.length;
    }
    // The stated number is given up with the post, so the same file can bring the post back as a new record.
    const removed = await client.query(
      `UPDATE posts SET deletion_state = 'DELETED', reported_post_id = NULL
       WHERE account_id = $1 AND scope_id = $2 AND content_metadata ->> 'importId' = $3 AND deletion_state = 'ACTIVE' AND external_post_id IS NULL AND metadata_source = 'IMPORT'
         AND NOT EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = posts.id AND ${inEffect("post_snapshots", "s")})`,
      [accountId, scopeId, importId],
    );
    const undo: UndoResult = { importId, withdrawn, removedPosts: removed.rowCount ?? 0 };
    await client.query("UPDATE collection_runs SET result_counts = $2::jsonb WHERE id = $1", [runId, JSON.stringify({ withdrawn, removedPosts: undo.removedPosts })]);
    await insertAuditEvent(client, { scopeId, actorUserId: input.actorUserId, action: "import.undo", targetIds: [importId, runId], operationId: randomUUID() });
    await client.query("UPDATE import_batches SET undone_at = $2, result = result || $3::jsonb WHERE id = $1", [importId, now, JSON.stringify({ undo })]);
    return undo;
  });
}
