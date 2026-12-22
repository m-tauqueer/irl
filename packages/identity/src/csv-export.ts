import type pg from "pg";
import { ContractError, countersFor, isOptionalMetric } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";
import { COUNTER_COLUMNS, SNAPSHOT_COLUMNS, exactCounter, metricReason, type SnapshotRow } from "./analytics-points.js";
import { postReadings } from "./post-readings.js";

const PAGE = 1000;
export type CsvFile = "posts" | "readings";

/** A count this app calculated or checked. It is written as it is, so a spreadsheet reads it as a number. */
interface Count { count: string | null }
type Cell = string | null | Count;

/**
 * One CSV cell. A missing value is an empty cell, never 0. Text is always quoted, and text a spreadsheet could run as a
 * formula gets a leading apostrophe: the first character decides, also after spaces, control characters or a line break,
 * and the full-width forms some spreadsheets accept count too.
 */
export function csvCell(value: Cell): string {
  if (value === null) return "";
  if (typeof value === "object") {
    if (value.count === null) return "";
    if (!/^-?\d+(\.\d+)?$/.test(value.count)) throw new Error("not a count");
    return value.count;
  }
  const text = value.replaceAll("\u0000", "");
  const risky = /(^|[\r\n])[\s\p{Cc}\u200b\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]/u.test(text) || /^[\t\r\n]/.test(text);
  return `"${(risky ? `'${text}` : text).replaceAll("\"", "\"\"")}"`;
}
const line = (cells: Cell[]): string => `${cells.map(csvCell).join(",")}\r\n`;
const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

const POST = ["post_id", "account_id", "account", "platform", "name", "link", "platform_post_id", "text", "published_at"];
const POST_SQL = `SELECT posts.id, posts.account_id, accounts.display_handle, accounts.platform, posts.manual_dedup_key, posts.canonical_url, posts.external_post_id, posts.content_metadata ->> 'text' AS text, posts.published_at
  FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id AND posts.deletion_state = 'ACTIVE'`;
interface PostRow { id: string; account_id: string; display_handle: string | null; platform: string; manual_dedup_key: string | null; canonical_url: string | null; external_post_id: string | null; text: string | null; published_at: Date | null }
const postCells = (row: PostRow): Cell[] => [row.id, row.account_id, row.display_handle, row.platform, row.manual_dedup_key, row.canonical_url, row.external_post_id, row.text, iso(row.published_at)];

/** What an empty count cell stands for: an approximate form, or why there is no value. */
function notes(row: SnapshotRow, platform: string): string | null {
  const found = countersFor(platform).filter((column) => exactCounter(row, column) === null && (!isOptionalMetric(column) || row.metric_metadata[column]?.display)).map((column) => {
    const display = row.metric_metadata[column]?.display;
    return display ? `${column} about ${display}` : `${column} ${metricReason(row, column, platform).toLowerCase().replaceAll("_", " ")}`;
  });
  return found.join("; ") || null;
}

/**
 * A scope's posts (latest exact counts) or readings (one row each, marked current, corrected or withdrawn) as CSV.
 * Removed posts are left out; the JSON export keeps them. Like the JSON export,
 * every page is read in its own short transaction that checks access again.
 */
export async function* exportCsv(pool: pg.Pool, input: { actorUserId: string; scopeId: string; file: CsvFile; accountId?: string | null; now?: Date }): AsyncGenerator<string> {
  const now = input.now ?? new Date();
  const accountId = input.accountId ?? null;
  const read = <T>(work: (client: pg.PoolClient) => Promise<T>) => withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    if (accountId && (await client.query("SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2", [accountId, input.scopeId])).rowCount !== 1) throw new ContractError("NOT_FOUND");
    return work(client);
  });
  await read(async () => undefined);
  // The byte order mark makes spreadsheets read the file as UTF-8.
  yield `\ufeff${[...POST, ...(input.file === "posts" ? COUNTER_COLUMNS.flatMap((column) => [column, `${column}_read_at`]) : ["reading_id", "read_at", "stored_at", "source", ...COUNTER_COLUMNS, "notes", "state", "replaces_reading_id", "replaced_by_reading_id"])].join(",")}\r\n`;
  for (let after = "00000000-0000-0000-0000-000000000000"; ;) {
    const page = await read(async (client) => {
      if (input.file === "posts") {
        const { rows } = await client.query<PostRow>(`${POST_SQL} WHERE posts.scope_id = $1 AND ($2::uuid IS NULL OR posts.account_id = $2) AND posts.id > $3 ORDER BY posts.id LIMIT ${PAGE}`, [input.scopeId, accountId, after]);
        const posts = rows.map((row) => ({ postId: row.id, platform: row.platform }));
        const latest: Array<Awaited<ReturnType<typeof postReadings>>> = [];
        for (const metric of COUNTER_COLUMNS) latest.push(await postReadings(client, { scopeId: input.scopeId, posts, metric, asOf: now, knowledgeCutoffAt: now }));
        return { size: rows.length, last: rows.at(-1)?.id, text: rows.map((row) => line([...postCells(row), ...latest.flatMap((found): Cell[] => { const used = found.get(row.id)?.last; return [{ count: used?.value ?? null }, iso(used?.observedAt ?? null)]; })])).join("") };
      }
      const { rows } = await client.query<SnapshotRow & PostRow & { reading_id: string; replaced_by: string | null; taken_back: boolean | null }>(
        `SELECT post.*, reading.*, post.id AS id, reading.id AS reading_id, later.id AS replaced_by, later.withdrawn AS taken_back
         FROM (SELECT ${SNAPSHOT_COLUMNS} FROM post_snapshots WHERE scope_id = $1 AND ($2::uuid IS NULL OR account_id = $2) AND NOT withdrawn AND id > $3
           AND EXISTS (SELECT 1 FROM posts WHERE posts.id = post_snapshots.post_id AND posts.deletion_state = 'ACTIVE') ORDER BY id LIMIT ${PAGE}) reading
         JOIN (${POST_SQL} WHERE posts.scope_id = $1) post ON post.id = reading.post_id
         LEFT JOIN LATERAL (SELECT id, withdrawn FROM post_snapshots later WHERE later.supersedes_snapshot_id = reading.id ORDER BY collected_at DESC, id DESC LIMIT 1) later ON true ORDER BY reading.id`, [input.scopeId, accountId, after]);
      return { size: rows.length, last: rows.at(-1)?.reading_id, text: rows.map((row) => line([...postCells(row), row.reading_id, iso(row.observed_at), iso(row.collected_at), row.source_kind.toLowerCase(), ...COUNTER_COLUMNS.map((column): Cell => ({ count: exactCounter(row, column) })), notes(row, row.platform), row.replaced_by === null ? "current" : row.taken_back ? "withdrawn" : "corrected", row.supersedes_snapshot_id, row.taken_back ? null : row.replaced_by])).join("") };
    });
    if (page.text) yield page.text;
    if (page.size < PAGE) return;
    after = page.last!;
  }
}
