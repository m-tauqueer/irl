import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { metricColumns, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";

// P04.S04.T02: bounded, versioned import with a reviewed preview and one atomic commit.
// Imported rows are self-reported (`IMPORT`, `SELF_REPORTED`); the ingestion time is the commit time.

export const IMPORT_FORMAT = "irl-import-csv-v1";
export const IMPORT_COLUMNS = ["post_id", "observed_at", "observation_key", "likes", "replies", "reposts", "impressions"] as const;
export const IMPORT_LIMITS = Object.freeze({ maxBytes: 256 * 1024, maxRows: 1000, previewTtlMs: 60 * 60 * 1000 });

const METRIC_COLUMNS = ["likes", "replies", "reposts", "impressions"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXACT = /^(?:0|[1-9]\d{0,18})$/;
const APPROXIMATE = /^\d{1,6}(?:\.\d{1,3})?[KMB]$/i;

export type ImportExclusion =
  | "COLUMN_COUNT" | "UNKNOWN_POST" | "POST_INACTIVE" | "UNKNOWN_PUBLICATION" | "MISSING_OBSERVED_AT" | "INVALID_OBSERVED_AT"
  | "FUTURE_OBSERVED_AT" | "BEFORE_PUBLICATION" | "INVALID_KEY" | "INVALID_METRIC" | "NO_METRICS" | "DUPLICATE_IN_FILE"
  | "ALREADY_IMPORTED" | "CONFLICTS_WITH_STORED";

interface StagedRow {
  row: number;
  postId: string;
  observedAt: string;
  observationKey: string;
  metrics: MetricDraft[];
}

export interface ImportSummary {
  total: number;
  additions: number;
  alreadyImported: number;
  approximateRows: number;
  rowsWithMissingValues: number;
  excluded: Array<{ row: number; reason: ImportExclusion; column?: string }>;
}

export interface ImportPreview {
  importId: string;
  formatVersion: typeof IMPORT_FORMAT;
  expiresAt: string;
  summary: ImportSummary;
  additions: Array<{ row: number; postId: string; observedAt: string; observationKey: string; values: Record<string, string | null> }>;
}

function invalid(): never {
  throw new ContractError("IMPORT_INVALID");
}

/** RFC 4180 CSV: comma separated, optional double quotes, "" escapes a quote. Values are never evaluated. */
export function parseImportCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!;
    if (quoted) {
      if (char === "\"") {
        if (content[index + 1] === "\"") { field += "\""; index += 1; }
        else quoted = false;
      } else field += char;
      continue;
    }
    if (char === "\"" && !fieldStarted) { quoted = true; fieldStarted = true; continue; }
    if (char === "\"") invalid();
    if (char === ",") { row.push(field); field = ""; fieldStarted = false; continue; }
    if (char === "\r" && content[index + 1] === "\n") continue;
    if (char === "\n" || char === "\r") {
      row.push(field); rows.push(row); row = []; field = ""; fieldStarted = false;
      continue;
    }
    field += char;
    fieldStarted = true;
  }
  if (quoted) invalid();
  if (fieldStarted || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((cells) => !(cells.length === 1 && cells[0]!.trim() === ""));
}

/** Blank is missing (never zero); an integer is exact; `1.2K` is an approximate display. */
export function parseImportCount(raw: string, name: string): MetricDraft {
  const value = raw.trim();
  if (value === "") return { name, availability: "NOT_RETURNED", quality: "EXACT", value: null };
  if (EXACT.test(value) && BigInt(value) <= 9223372036854775807n) return { name, availability: "PRESENT", quality: "EXACT", value };
  // The suffix is normalised so `1.2k` and `1.2K` are the same declared display.
  if (APPROXIMATE.test(value)) return { name, availability: "PRESENT", quality: "APPROXIMATE", display: value.toUpperCase() };
  throw new SchemaError();
}

/** Import keys have their own namespace, so an import never matches (or is matched by) a hand-entered observation. */
function snapshotKey(scopeId: string, accountId: string, postId: string, observationKey: string): string {
  return createHash("sha256").update(JSON.stringify(["import", scopeId, accountId, postId, observationKey])).digest("hex");
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

/** An ISO 8601 instant with a zone. Impossible calendar values (Feb 30, 24:00) are rejected, never rolled over. */
export function parseImportInstant(raw: string): Date | null {
  const match = INSTANT.exec(raw);
  if (!match) return null;
  const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((index) => Number(match[index]));
  const second = Number(match[6] ?? "0");
  const millis = Number((match[7] ?? "0").padEnd(3, "0"));
  const offsetHours = match[8] === "Z" ? 0 : Number(match[10]);
  const offsetMinutes = match[8] === "Z" ? 0 : Number(match[11]);
  const daysInMonth = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  if (month! < 1 || month! > 12 || day! < 1 || day! > daysInMonth || hour! > 23 || minute! > 59 || second > 59 || offsetHours > 23 || offsetMinutes > 59) return null;
  const sign = match[9] === "-" ? -1 : 1;
  const utc = Date.UTC(year!, month! - 1, day!, hour!, minute!, second, millis) - sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  return new Date(utc);
}

function contentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function previewImportBatch(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; format: unknown; content: unknown; now?: Date },
): Promise<ImportPreview> {
  if (input.format !== IMPORT_FORMAT) invalid();
  if (typeof input.content !== "string" || input.content.includes("\u0000") || Buffer.byteLength(input.content, "utf8") > IMPORT_LIMITS.maxBytes) invalid();
  const content = input.content.replace(/^\uFEFF/, "");
  const table = parseImportCsv(content);
  const header = table[0]?.map((cell) => cell.trim().toLowerCase());
  if (!header || header.length !== IMPORT_COLUMNS.length || new Set(header).size !== header.length || !IMPORT_COLUMNS.every((column) => header.includes(column))) invalid();
  const body = table.slice(1);
  if (body.length === 0 || body.length > IMPORT_LIMITS.maxRows) invalid();
  const column = (cells: string[], name: (typeof IMPORT_COLUMNS)[number]) => cells[header.indexOf(name)] ?? "";
  const now = input.now ?? new Date();

  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const account = await client.query<{ platform: string }>("SELECT platform FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (account.rowCount !== 1) throw new ContractError("NOT_FOUND");
    // Expired, uncommitted previews are kept no longer than their review window.
    await client.query("DELETE FROM import_batches WHERE scope_id = $1 AND state = 'PREVIEWED' AND expires_at <= $2", [input.scopeId, now]);
    const ids = [...new Set(body.map((cells) => column(cells, "post_id").trim()).filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
    // Only this account's posts in this scope resolve; any other id reads the same as a missing one.
    const posts = await client.query<{ id: string; published_at: Date | null; deletion_state: string }>(
      "SELECT id, published_at, deletion_state FROM posts WHERE scope_id = $1 AND account_id = $2 AND id = ANY($3::uuid[])",
      [input.scopeId, input.accountId, ids],
    );
    const byId = new Map(posts.rows.map((post) => [post.id, post]));
    const summary: ImportSummary = { total: body.length, additions: 0, alreadyImported: 0, approximateRows: 0, rowsWithMissingValues: 0, excluded: [] };
    const staged: StagedRow[] = [];
    const seen = new Set<string>();
    for (const [index, cells] of body.entries()) {
      const row = index + 2;
      const exclude = (reason: ImportExclusion, columnName?: string) => summary.excluded.push({ row, reason, ...(columnName ? { column: columnName } : {}) });
      if (cells.length !== header.length) { exclude("COLUMN_COUNT"); continue; }
      const postId = column(cells, "post_id").trim().toLowerCase();
      const post = UUID.test(postId) ? byId.get(postId) : undefined;
      if (!post) { exclude("UNKNOWN_POST"); continue; }
      if (post.deletion_state !== "ACTIVE") { exclude("POST_INACTIVE"); continue; }
      if (!post.published_at) { exclude("UNKNOWN_PUBLICATION"); continue; }
      const observedRaw = column(cells, "observed_at").trim();
      // An unknown observation time is excluded, never replaced by an invented one.
      if (!observedRaw) { exclude("MISSING_OBSERVED_AT"); continue; }
      const observedAt = parseImportInstant(observedRaw);
      if (!observedAt || Number.isNaN(observedAt.getTime())) { exclude("INVALID_OBSERVED_AT"); continue; }
      if (observedAt.getTime() > now.getTime()) { exclude("FUTURE_OBSERVED_AT"); continue; }
      if (observedAt.getTime() < post.published_at.getTime()) { exclude("BEFORE_PUBLICATION"); continue; }
      const observationKey = column(cells, "observation_key").trim();
      if (!observationKey || observationKey.length > 120) { exclude("INVALID_KEY"); continue; }
      let metrics: MetricDraft[];
      try {
        metrics = METRIC_COLUMNS.map((name) => {
          try { return parseImportCount(column(cells, name), name); }
          catch (error) { if (error instanceof SchemaError) throw Object.assign(new SchemaError(), { column: name }); throw error; }
        });
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        exclude("INVALID_METRIC", (error as SchemaError & { column?: string }).column);
        continue;
      }
      // Instagram has views, not impressions; the two must not share a column.
      if (account.rows[0]!.platform === "instagram" && metrics.some((metric) => metric.name === "impressions" && metric.availability === "PRESENT")) { exclude("INVALID_METRIC", "impressions"); continue; }
      if (metrics.every((metric) => metric.availability !== "PRESENT")) { exclude("NO_METRICS"); continue; }
      // One observation per key, and one per post and instant: a second reading at the same moment is a duplicate.
      const identity = `${postId}\u0000${observationKey}`;
      const instant = `${postId}\u0000@${observedAt.toISOString()}`;
      if (seen.has(identity) || seen.has(instant)) { exclude("DUPLICATE_IN_FILE"); continue; }
      seen.add(identity);
      seen.add(instant);
      const normalized = metricColumns(metrics, "manual", "post");
      const stored = await client.query<{ observed_at: Date; metric_metadata: unknown }>(
        "SELECT observed_at, metric_metadata FROM post_snapshots WHERE observation_key = $1 AND scope_id = $2 AND post_id = $3 AND source_kind = 'IMPORT'",
        [snapshotKey(input.scopeId, input.accountId, postId, observationKey), input.scopeId, postId],
      );
      if (stored.rows[0]) {
        const same = stored.rows[0].observed_at.getTime() === observedAt.getTime() && isDeepStrictEqual(stored.rows[0].metric_metadata, JSON.parse(JSON.stringify(normalized.metadata)));
        if (same) summary.alreadyImported += 1;
        else exclude("CONFLICTS_WITH_STORED");
        continue;
      }
      if (metrics.some((metric) => metric.quality === "APPROXIMATE")) summary.approximateRows += 1;
      if (metrics.some((metric) => metric.availability !== "PRESENT")) summary.rowsWithMissingValues += 1;
      staged.push({ row, postId, observedAt: observedAt.toISOString(), observationKey, metrics });
    }
    summary.additions = staged.length;
    const importId = randomUUID();
    const expiresAt = new Date(now.getTime() + IMPORT_LIMITS.previewTtlMs);
    await client.query(
      `INSERT INTO import_batches (id, scope_id, account_id, format_version, content_hash, requested_by_user_id, state, rows, summary, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PREVIEWED', $7::jsonb, $8::jsonb, $9, $10)`,
      [importId, input.scopeId, input.accountId, IMPORT_FORMAT, contentHash(content), input.actorUserId, JSON.stringify(staged), JSON.stringify(summary), now, expiresAt],
    );
    return {
      importId,
      formatVersion: IMPORT_FORMAT,
      expiresAt: expiresAt.toISOString(),
      summary,
      additions: staged.map((row) => ({
        row: row.row, postId: row.postId, observedAt: row.observedAt, observationKey: row.observationKey,
        values: Object.fromEntries(row.metrics.map((metric) => [metric.name, metric.availability !== "PRESENT" ? null : metric.quality === "APPROXIMATE" ? metric.display ?? null : metric.value ?? null])),
      })),
    };
  });
}

export interface ImportCommitResult {
  importId: string;
  runId: string;
  inserted: number;
  replayed: number;
}

/**
 * Commits exactly the previewed additions in one transaction, or nothing. The caller approves the reviewed
 * addition count, and must accept explicitly when the preview excluded rows. A replay returns the stored
 * result; a post changed since the preview fails the whole commit.
 */
export async function commitImportBatch(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; importId: string; expectedAdditions: number; acceptExcluded: boolean; now?: Date },
): Promise<ImportCommitResult> {
  if (!Number.isSafeInteger(input.expectedAdditions) || input.expectedAdditions < 0 || typeof input.acceptExcluded !== "boolean") throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const batch = await client.query<{ account_id: string; state: string; rows: StagedRow[]; summary: ImportSummary; result: ImportCommitResult | null; expires_at: Date }>(
      "SELECT account_id, state, rows, summary, result, expires_at FROM import_batches WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [input.importId, input.scopeId],
    );
    const stored = batch.rows[0];
    if (!stored) throw new ContractError("NOT_FOUND");
    // The ingestion time is taken once the batch lock is held, so rows are never stamped before they could commit.
    const now = input.now ?? new Date();
    if (stored.state === "COMMITTED" && stored.result) return stored.result;
    if (stored.expires_at.getTime() <= now.getTime()) throw new ContractError("CONFLICT");
    if (input.expectedAdditions !== stored.rows.length) throw new ContractError("CONFLICT");
    if (stored.summary.excluded.length > 0 && !input.acceptExcluded) invalid();
    if (stored.rows.length === 0) invalid();
    const account = await client.query<{ generation: number }>("SELECT generation FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE", [stored.account_id, input.scopeId]);
    if (!account.rows[0]) throw new ContractError("NOT_FOUND");
    const binding = await client.query<{ id: string }>(
      "SELECT id FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'IMPORT' AND superseded_at IS NULL",
      [stored.account_id, input.scopeId],
    );
    let bindingId = binding.rows[0]?.id;
    if (!bindingId) {
      bindingId = randomUUID();
      await client.query(
        `INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status)
         VALUES ($1, $2, $3, 'IMPORT', $4, $4, 'ACTIVE')`,
        [bindingId, input.scopeId, stored.account_id, IMPORT_FORMAT],
      );
    }
    const runId = randomUUID();
    await client.query(
      `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, finished_at, checkpoints)
       VALUES ($1, $2, $3, 'IMPORT', $4, $5, $6, 'SUCCEEDED', $7, $7, $8::jsonb)`,
      [runId, input.scopeId, stored.account_id, input.actorUserId, `import:${input.importId}`, account.rows[0].generation, now, JSON.stringify({ importId: input.importId, formatVersion: IMPORT_FORMAT })],
    );
    let inserted = 0;
    let replayed = 0;
    for (const row of stored.rows) {
      const post = await client.query<{ published_at: Date | null }>(
        "SELECT published_at FROM posts WHERE id = $1 AND account_id = $2 AND scope_id = $3 AND deletion_state = 'ACTIVE' FOR SHARE",
        [row.postId, stored.account_id, input.scopeId],
      );
      const observedAt = new Date(row.observedAt);
      const publishedAt = post.rows[0]?.published_at;
      if (!publishedAt || observedAt.getTime() < publishedAt.getTime() || observedAt.getTime() > now.getTime()) throw new ContractError("CONFLICT");
      const metrics = metricColumns(row.metrics, "manual", "post");
      const key = snapshotKey(input.scopeId, stored.account_id, row.postId, row.observationKey);
      const quality = row.metrics.some((metric) => metric.availability === "PRESENT" && metric.quality === "APPROXIMATE") ? "APPROXIMATE" : "EXACT";
      const written = await client.query(
        `INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes, replies, reposts, impressions)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'LIFETIME', 'IMPORT', 'SELF_REPORTED', $10, 'observation-manual-stub-v1', $11, $12::jsonb, $13, $14, $15, $16)
         ON CONFLICT (observation_key) DO NOTHING`,
        [randomUUID(), input.scopeId, stored.account_id, row.postId, bindingId, runId, key, observedAt, now, IMPORT_FORMAT, quality, JSON.stringify(metrics.metadata),
          metrics.columns.likes ?? null, metrics.columns.replies ?? null, metrics.columns.reposts ?? null, metrics.columns.impressions ?? null],
      );
      if (written.rowCount === 1) { inserted += 1; continue; }
      // Written meanwhile by another import or entry with the same key: a no-op only when identical.
      const prior = await client.query<{ post_id: string; observed_at: Date; metric_metadata: unknown; source_kind: string }>("SELECT post_id, observed_at, metric_metadata, source_kind FROM post_snapshots WHERE observation_key = $1", [key]);
      const same = prior.rows[0];
      if (!same || same.source_kind !== "IMPORT" || same.post_id !== row.postId || same.observed_at.getTime() !== observedAt.getTime() || !isDeepStrictEqual(same.metric_metadata, JSON.parse(JSON.stringify(metrics.metadata)))) throw new ContractError("CONFLICT");
      replayed += 1;
    }
    const result: ImportCommitResult = { importId: input.importId, runId, inserted, replayed };
    await client.query(
      "UPDATE collection_runs SET result_counts = $2::jsonb WHERE id = $1",
      [runId, JSON.stringify({ inserted, replayed, excluded: stored.summary.excluded.length, alreadyImported: stored.summary.alreadyImported })],
    );
    await insertAuditEvent(client, { scopeId: input.scopeId, actorUserId: input.actorUserId, action: "import.commit", targetIds: [input.importId, runId], operationId: input.importId });
    await client.query(
      "UPDATE import_batches SET state = 'COMMITTED', committed_at = $2, committed_by_user_id = $3, result = $4::jsonb WHERE id = $1",
      [input.importId, now, input.actorUserId, JSON.stringify(result)],
    );
    return result;
  });
}
