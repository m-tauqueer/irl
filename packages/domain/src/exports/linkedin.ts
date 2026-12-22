import { ExportFileError, exportCount, type ParsedExport } from "./types.js";
import type { Workbook } from "./xlsx.js";

const POST_SHEET = "Post analytics";
const FOLLOWER_SHEET = "FOLLOWERS";
const COUNTS: Record<string, string> = {
  Impressions: "impressions", "Members reached": "membersReached", Reactions: "reactions", Comments: "comments", Reposts: "reposts", Saves: "saves", "Sends on LinkedIn": "sends",
  "Profile viewers from this post": "profileViewers", "Followers gained from this post": "followersGained", "Social engagements": "socialEngagements", "Link engagements": "linkEngagements",
  "Premium custom button engagements": "customButtonEngagements",
};
const HOUR = 3_600_000, DAY = 24 * HOUR, MINUTE = 60_000;

/** Both readings of a numeric date. The files never say which order they use. */
function bothOrders(raw: string): { monthFirst: number | null; dayFirst: number | null } | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const [first, second, year] = match.slice(1).map(Number) as [number, number, number];
  const day = (month: number, date: number) => { const at = Date.UTC(year, month - 1, date); return month >= 1 && month <= 12 && date >= 1 && new Date(at).getUTCDate() === date ? at : null; };
  return { monthFirst: day(first, second), dayFirst: day(second, first) };
}

/** The creation time inside a LinkedIn post number. Undocumented by LinkedIn; it agrees with the one real file seen. */
export function linkedInPostTime(id: string): Date | null {
  if (!/^\d{19}$/.test(id)) return null;
  const at = new Date(Number(BigInt(id) >> 22n));
  return at.getTime() >= Date.UTC(2010, 0, 1) ? at : null;
}

/** One post, one file: label and value rows, then viewer demographics, which are not read. */
function parsePost(book: Workbook): ParsedExport {
  const values = new Map<string, { row: number; value: string }>();
  for (const [row, cells] of [...book.read(POST_SHEET)].sort(([a], [b]) => a - b)) {
    const label = (cells[0] ?? "").trim();
    if (label === "Post viewer demographics") break;
    if (label === "") continue;
    if (values.has(label)) throw new ExportFileError("LINKEDIN_LAYOUT", label);
    values.set(label, { row, value: (cells[1] ?? "").trim() });
  }
  const url = values.get("Post URL")?.value ?? "", date = values.get("Post Date")?.value ?? "", time = values.get("Post Publish Time")?.value ?? "";
  if (!url || !date || !time) throw new ExportFileError("LINKEDIN_LAYOUT", [...values.keys()].slice(0, 6).join(", "));
  const address = /^https:\/\/www\.linkedin\.com\/(?:posts\/([^/?#]{1,300}?)[-_]|feed\/update\/urn:li:)(activity|share|ugcPost)[-:](\d{19})(?:-[\w-]{1,20})?\/?(?:[?#].*)?$/.exec(url);
  const created = address ? linkedInPostTime(address[3]!) : null;
  if (!address || !created) throw new ExportFileError("LINKEDIN_POST_ID", url);
  const clock = /^(\d{1,2}):(\d{2})\s?([AP])M$/i.exec(time), orders = bothOrders(date);
  if (!clock || !orders || Number(clock[1]) < 1 || Number(clock[1]) > 12 || Number(clock[2]) > 59) throw new ExportFileError("AMBIGUOUS_DATE", `${date} ${time}`);
  const minutes = (Number(clock[1]) % 12 + (/p/i.test(clock[3]!) ? 12 : 0)) * 60 + Number(clock[2]);
  // The file shows the reader's own clock and names no zone. The post number gives the instant; the written time must be
  // that instant in a real zone (a quarter-hour offset of at most 14 hours), which also settles the order of the date.
  const agrees = (day: number | null) => {
    if (day === null) return false;
    const offset = day + minutes * MINUTE - Math.floor(created.getTime() / MINUTE) * MINUTE;
    const quarter = Math.abs(offset) % (15 * MINUTE);
    return Math.abs(offset) <= 14 * HOUR + MINUTE && Math.min(quarter, 15 * MINUTE - quarter) <= MINUTE;
  };
  if (!agrees(orders.monthFirst) && !agrees(orders.dayFirst)) throw new ExportFileError("AMBIGUOUS_DATE", `${date} ${time}`);
  const counts: Record<string, string | null> = {};
  for (const [label, name] of Object.entries(COUNTS)) {
    const found = values.get(label);
    if (!found) continue;
    const value = exportCount(found.value);
    if (value === undefined) throw new ExportFileError("INVALID_COUNT", `${label}: ${found.value}`);
    counts[name] = value;
  }
  if (Object.values(counts).every((value) => value === null)) throw new ExportFileError("NO_ROWS");
  // A profile name in an address has no underscore; the words of the post follow it after one.
  const handle = address[1] ? address[1].split("_")[0]!.toLowerCase() : null;
  const known = new Set([...Object.keys(COUNTS), "Post URL", "Post Date", "Post Publish Time", "Discovery", "Profile activity", "Engagement"]);
  return {
    format: "linkedin-post-xlsx-v1", platform: "linkedin", handles: handle ? [handle] : [], total: 1, skipped: [], startingWithMention: 0, followers: null, ignoredColumns: [...values.keys()].filter((label) => !known.has(label)),
    posts: [{ row: values.get("Post URL")!.row, platformPostId: `urn:li:${address[2]}:${address[3]}`, url: url.replace(/[?#].*$/, ""), handle, publishedAt: created.toISOString(), text: null, kind: null, counts }],
  };
}

/** Only the follower total. Post numbers in this file cover the chosen range, so they are not lifetime counts. */
function parseAggregate(book: Workbook): ParsedExport {
  const rows = [...book.read(FOLLOWER_SHEET)].sort(([a], [b]) => a - b).map(([, cells]) => cells);
  const heading = /^Total followers on (\d{1,2}\/\d{1,2}\/\d{4})\s*:?$/.exec((rows[0]?.[0] ?? "").trim());
  if (!heading) throw new ExportFileError("LINKEDIN_LAYOUT", rows[0]?.[0] ?? "");
  const value = exportCount(rows[0]![1] ?? "");
  if (!value) throw new ExportFileError("INVALID_COUNT", rows[0]![1] ?? "");
  const total = bothOrders(heading[1]!)!;
  const daily = rows.slice(1).flatMap((cells) => bothOrders(cells[0] ?? "") ?? []);
  // The daily rows below run one day at a time up to the total's date. Only the right order of day and month does that.
  const fits = (["monthFirst", "dayFirst"] as const).filter((order) => total[order] !== null && daily.length > 0 && daily.at(-1)![order] === total[order]
    && daily.every((item, index) => item[order] !== null && (index === 0 || item[order]! - daily[index - 1]![order]! === DAY)));
  const dates = [...new Set(fits.map((order) => total[order]!))];
  if (dates.length !== 1) throw new ExportFileError("AMBIGUOUS_DATE", heading[1]!);
  return {
    format: "linkedin-aggregate-xlsx-v1", platform: "linkedin", handles: [], total: 1, posts: [], skipped: [], ignoredColumns: [], startingWithMention: 0,
    followers: { date: new Date(dates[0]!).toISOString().slice(0, 10), value },
  };
}

export function parseLinkedInWorkbook(book: Workbook): ParsedExport {
  if (book.sheets.includes(POST_SHEET)) return parsePost(book);
  if (book.sheets.includes(FOLLOWER_SHEET) && book.sheets.includes("ENGAGEMENT")) return parseAggregate(book);
  // The name of this one sheet is the same in the French files seen, so it marks a LinkedIn file in another language.
  if (book.sheets.includes("ENGAGEMENT")) throw new ExportFileError("LINKEDIN_LANGUAGE", book.sheets.join(", "));
  throw new ExportFileError("UNKNOWN_FORMAT", book.sheets.join(", "));
}
