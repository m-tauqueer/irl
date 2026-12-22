import { EXPORT_FILE_LIMITS, ExportFileError, exportCount, withoutRepeats, type ExportPost, type ParsedExport, type SkippedRow } from "./types.js";

const COUNTS: Record<string, string> = {
  impressions: "impressions", likes: "likes", replies: "replies", reposts: "reposts", bookmarks: "bookmarks", shares: "shares", share: "shares",
  engagements: "engagements", "new follows": "newFollows", "profile visits": "profileVisits", "detail expands": "detailExpands",
  "url clicks": "urlClicks", "hashtag clicks": "hashtagClicks", "permalink clicks": "permalinkClicks",
};
const NEEDED = ["post id", "date", "post text", "impressions", "likes", "replies", "reposts"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY = 86_400_000;
const X_EPOCH = 1_288_834_974_657n;
/** Post numbers carry their creation time from this number on (November 2010). */
const FIRST_TIMED_ID = 29_700_000_000n;

export const isXContent = (columns: Map<string, number>): boolean => NEEDED.every((name) => columns.has(name)) && (columns.has("post link") || columns.has("link"));

/** The creation time inside an X post number. */
export function xPostTime(id: string): Date | null {
  if (!/^\d{11,19}$/.test(id) || BigInt(id) < FIRST_TIMED_ID) return null;
  return new Date(Number((BigInt(id) >> 22n) + X_EPOCH));
}

/** `Thu, Jan 9, 2025` (a UTC day) or the older `Mon Feb 10 2025` (a day in an unstated zone). */
function writtenDay(raw: string): { day: number; zoned: boolean } | null {
  const match = /^[A-Za-z]{3}(,?) ([A-Za-z]{3}) (\d{1,2})(,?) (\d{4})$/.exec(raw.trim());
  if (!match || match[1] !== match[4]) return null;
  const month = MONTHS.indexOf(match[2]!.toLowerCase()), date = Number(match[3]), year = Number(match[5]);
  const day = Date.UTC(year, month, date);
  return month < 0 || date < 1 || new Date(day).getUTCDate() !== date ? null : { day, zoned: match[1] === "" };
}

/** The post list from X analytics ("Content" export). It holds posts and replies and does not tell them apart. */
export function parseXContent(table: string[][], columns: Map<string, number>): ParsedExport {
  const header = table[0]!;
  const linkColumn = columns.has("post link") ? "post link" : "link";
  const counted = [...columns].flatMap(([name, index]) => COUNTS[name] ? [{ name: COUNTS[name], index }] : []);
  const used = new Set([...Object.keys(COUNTS), "post id", "date", "post text", linkColumn]);
  const skipped: SkippedRow[] = [];
  const read: ExportPost[] = [];
  let numericDates = 0;
  for (const [index, cells] of table.slice(1).entries()) {
    const row = index + 2;
    const skip = (reason: SkippedRow["reason"], column?: string) => { skipped.push({ row, reason, ...(column ? { column } : {}) }); };
    if (cells.length !== header.length) { skip("COLUMN_COUNT"); continue; }
    const cell = (name: string) => cells[columns.get(name)!]!.trim();
    const id = cell("post id"), link = cell(linkColumn);
    // X lists some posts without a number, linked to /status/undefined. There is nothing to attach a reading to.
    if (id === "" || link.endsWith("/status/undefined")) { skip("NOT_A_POST"); continue; }
    const address = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,20})\/?$/.exec(link);
    // A spreadsheet keeps 15 digits of a number. The rest of the post number is gone, so the file is refused.
    if (/^\d(?:[.,]\d+)?e\+?\d+$/i.test(id) || (address && address[2] !== id && /^\d{15}0+$/.test(id))) throw new ExportFileError("X_IDS_ROUNDED", id);
    const published = xPostTime(id);
    if (!published) { skip("INVALID_POST_ID"); continue; }
    if (!address) { skip("INVALID_LINK"); continue; }
    if (address[2] !== id) { skip("LINK_MISMATCH"); continue; }
    const date = cell("date");
    if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(date)) { numericDates += 1; skip("INVALID_DATE"); continue; }
    const written = writtenDay(date);
    if (!written) { skip("INVALID_DATE"); continue; }
    // Two independent statements of the same day must agree. Only the older layout may be a day off, for its zone.
    const apart = Math.abs(Math.floor(published.getTime() / DAY) * DAY - written.day);
    if (apart > (written.zoned ? DAY : 0)) { skip("DATE_MISMATCH"); continue; }
    const counts: Record<string, string | null> = {};
    let wrong: string | undefined;
    for (const column of counted) {
      const value = exportCount(cells[column.index]!);
      if (value === undefined) { wrong = header[column.index]!; break; }
      counts[column.name] = value;
    }
    if (wrong !== undefined) { skip("INVALID_COUNT", wrong.trim().slice(0, 60)); continue; }
    if (["impressions", "likes", "replies", "reposts"].every((name) => counts[name] === null)) { skip("NO_COUNTS"); continue; }
    const text = cells[columns.get("post text")!]!;
    const handle = address[1]!;
    read.push({ row, platformPostId: id, url: `https://x.com/${handle}/status/${id}`, handle: handle.toLowerCase(), publishedAt: published.toISOString(), text: text.trim() === "" ? null : text, kind: null, counts });
  }
  // Day and month cannot be told apart once a spreadsheet has rewritten them.
  if (numericDates > 0) throw new ExportFileError("DATES_CHANGED", table.slice(1).map((cells) => cells[columns.get("date")!] ?? "").find((value) => /^\d/.test(value.trim())) ?? null);
  const posts = withoutRepeats(read, skipped);
  return {
    format: "x-content-csv-v1", platform: "x", handles: [...new Set(posts.map((post) => post.handle!))].sort(), total: table.length - 1, posts,
    skipped: skipped.sort((a, b) => a.row - b.row), ignoredColumns: header.filter((_, index) => ![...columns].some(([name, at]) => at === index && used.has(name))).slice(0, EXPORT_FILE_LIMITS.maxColumns),
    startingWithMention: posts.filter((post) => /^\s*@\w/.test(post.text ?? "")).length, followers: null,
  };
}
