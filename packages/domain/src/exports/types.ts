// Files a platform gives to a creator (decision 0027). Parsers are pure: bytes in, typed rows or a named refusal out.
// Everything in a file is untrusted text. Nothing is evaluated, and a file never proves who owns an account.

export type ExportFormat = "x-content-csv-v1" | "instagram-content-csv-v1" | "linkedin-post-xlsx-v1" | "linkedin-aggregate-xlsx-v1";

export type ExportRefusal =
  | "EMPTY" | "TOO_LARGE" | "TOO_MANY_ROWS" | "NOT_UTF8" | "BROKEN_CSV" | "FIELD_TOO_LONG" | "DUPLICATE_COLUMNS" | "UNKNOWN_FORMAT" | "NO_ROWS"
  | "OWN_CSV" | "X_DAILY_TOTALS" | "X_IDS_ROUNDED" | "DATES_CHANGED" | "INSTAGRAM_STORIES" | "INSTAGRAM_NO_ACCOUNT" | "LINKEDIN_PAGE_FILE" | "OLD_EXCEL"
  | "BROKEN_XLSX" | "UNSAFE_XLSX" | "XLSX_FORMULAS" | "LINKEDIN_LANGUAGE" | "LINKEDIN_LAYOUT" | "LINKEDIN_POST_ID" | "AMBIGUOUS_DATE" | "INVALID_COUNT" | "TOO_SLOW" | "READER_BUSY";

/** The whole file is refused. `found` is short text from the file, or a limit, for the message; show it as text only. */
export class ExportFileError extends Error {
  readonly reason: ExportRefusal;
  readonly found: string | null;
  constructor(reason: ExportRefusal, found: string | null = null) {
    super(`The file was refused: ${reason}`);
    this.name = "ExportFileError";
    this.reason = reason;
    this.found = found === null ? null : cleanText(found, 300);
  }
}

export type RowSkip =
  | "COLUMN_COUNT" | "NOT_A_POST" | "INVALID_POST_ID" | "INVALID_LINK" | "LINK_MISMATCH" | "INVALID_DATE" | "DATE_MISMATCH" | "NOT_LIFETIME" | "INVALID_ACCOUNT"
  | "STORY" | "INVALID_COUNT" | "NO_COUNTS" | "REPEATED_IN_FILE" | "CONFLICT_IN_FILE";

export interface SkippedRow { row: number; reason: RowSkip; column?: string }

export interface ExportPost {
  /** The line a spreadsheet shows for this record; the header is 1. */
  row: number;
  platformPostId: string;
  url: string;
  /** The account named in the row, lower case and without @. Null when the file names none. */
  handle: string | null;
  /** ISO instant. */
  publishedAt: string;
  text: string | null;
  /** What the file calls the post, never a guess. */
  kind: string | null;
  /** Exact counts as decimal strings; null means the file left it blank, which is missing and never zero. */
  counts: Record<string, string | null>;
}

export interface ParsedExport {
  format: ExportFormat;
  platform: "x" | "instagram" | "linkedin";
  /** Every account named by the file's usable rows. */
  handles: string[];
  /** Records after the header, before anything was skipped. */
  total: number;
  posts: ExportPost[];
  skipped: SkippedRow[];
  /** Columns that were found but are not understood, so they are not used. */
  ignoredColumns: string[];
  /** X only: posts whose text begins with @name. The file does not say which of them are replies. */
  startingWithMention: number;
  followers: { date: string; value: string } | null;
}

export const EXPORT_FILE_LIMITS = Object.freeze({
  // The largest real file seen is 218 KB for 902 posts. This allows about 27 posts and replies a day for a year.
  maxBytes: 5 * 1024 * 1024, maxRows: 10_000, maxColumns: 100, maxFieldChars: 100_000,
});

const COUNT = /^(?:0|[1-9]\d{0,18})$/;
/** Exact counts only. Undefined means the value is not a count. */
export function exportCount(raw: string): string | null | undefined {
  const value = raw.trim();
  if (value === "") return null;
  return COUNT.test(value) && BigInt(value) <= 9223372036854775807n ? value : undefined;
}

/** One line of text without control, zero-width or direction-changing characters, cut at a character boundary. */
export function cleanText(value: string, max: number): string {
  // Cut first: a found text can be as long as the whole file.
  const line = value.slice(0, max * 20).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "").replace(/ {2,}/g, " ").trim();
  const characters = Array.from(line);
  return characters.length <= max ? line : `${characters.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Drops repeated posts: equal repeats keep the first, different ones keep none, because neither can be trusted. */
export function withoutRepeats(posts: ExportPost[], skipped: SkippedRow[]): ExportPost[] {
  const seen = new Map<string, { first: ExportPost; values: string; agree: boolean }>();
  for (const post of posts) {
    const values = JSON.stringify([post.publishedAt, post.counts]);
    const same = seen.get(post.platformPostId);
    if (!same) seen.set(post.platformPostId, { first: post, values, agree: true });
    else if (same.values !== values) same.agree = false;
  }
  return posts.filter((post) => {
    const same = seen.get(post.platformPostId)!;
    if (same.agree && same.first === post) return true;
    skipped.push({ row: post.row, reason: same.agree ? "REPEATED_IN_FILE" : "CONFLICT_IN_FILE" });
    return false;
  });
}
