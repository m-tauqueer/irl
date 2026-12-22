import { formatCount, formatUtc } from "./format.ts";

/** Plain wording for uploaded platform files. `found` is text from the file and is always shown as text. */
export interface Refusal { reason?: string; found?: string | null; at?: string | null; code?: string }
export interface SkipGroup { reason: string; count: number; rows: Array<{ row: number; column?: string; stored?: string; file?: string }> }

export const FORMAT_NAME: Record<string, string> = {
  "x-content-csv-v1": "X post list (Content export)", "instagram-content-csv-v1": "Instagram post list (Meta Business Suite)",
  "linkedin-post-xlsx-v1": "LinkedIn numbers for one post", "linkedin-aggregate-xlsx-v1": "LinkedIn creator analytics (follower total)",
};
const PLATFORM: Record<string, string> = { x: "X", instagram: "Instagram", linkedin: "LinkedIn" };
export const SUPPORTED = "irl can import the Content export from X analytics (CSV). It also recognises the Instagram post list from Meta Business Suite and LinkedIn creator analytics, but cannot store them yet.";
const quoted = (text: string | null | undefined, max = 160) => text ? `“${text.length > max ? `${text.slice(0, max)}…` : text}”` : "nothing readable";

export function refusalText({ reason, found, at, code }: Refusal): string {
  switch (reason) {
    case "EMPTY": return "The file is empty.";
    case "NO_ROWS": return "The file has headings but no posts. Choose a longer date range and download it again.";
    case "TOO_LARGE": return `The file is larger than ${Math.round(Number(found ?? 0) / 1_048_576) || 5} MB. Download a shorter date range.`;
    case "TOO_MANY_ROWS": return `The file has more than ${formatCount(found ?? "10000")} rows. Download a shorter date range.`;
    case "NOT_UTF8": return "The file is not readable text. It may have been saved again by another program. Upload the original download.";
    case "BROKEN_CSV": return `The file is damaged near row ${found ?? "?"}: a quote or column is out of place. Upload the original download.`;
    case "FIELD_TOO_LONG": return `A text in row ${found ?? "?"} is far longer than a post can be. Upload the original download.`;
    case "DUPLICATE_COLUMNS": return `The column ${quoted(found)} appears twice, so its values cannot be told apart. Upload the original download.`;
    case "UNKNOWN_FORMAT": return `This file is not one irl knows. It contains ${quoted(found)}. ${SUPPORTED} If your platform is set to another language, switch it to English and download again.`;
    case "OWN_CSV": return "This is irl's own CSV format. Open “Other CSV” below to upload it.";
    case "X_DAILY_TOTALS": return "This is X's daily account overview, not the post list. In X analytics, open the Content tab and download from there.";
    case "X_IDS_ROUNDED": return `The post numbers were rounded by a spreadsheet program (found ${quoted(found)}), so posts can no longer be identified. Upload the original download without opening and saving it.`;
    case "DATES_CHANGED": return `The dates were rewritten by a spreadsheet program (found ${quoted(found)}), so day and month can be confused. Upload the original download.`;
    case "INSTAGRAM_STORIES": return "This is a story export. Stories expire and are counted differently, so irl does not import them. Export posts and reels instead.";
    case "INSTAGRAM_NO_ACCOUNT": return "The file does not name its account, so irl cannot check that it is yours. Upload the original download from Meta Business Suite.";
    case "LINKEDIN_PAGE_FILE": return "This comes from a LinkedIn Page. irl reads creator analytics files (.xlsx) from a personal profile only.";
    case "OLD_EXCEL": return "This is an old Excel file (.xls), the kind LinkedIn Pages export. irl cannot read it.";
    case "LINKEDIN_LANGUAGE": return `This LinkedIn file is not in English (its sheets are ${quoted(found)}). Set LinkedIn to English and download it again.`;
    case "LINKEDIN_LAYOUT": return `This looks like a LinkedIn file, but its layout is new to irl (found ${quoted(found)}). Nothing was read, to avoid wrong numbers.`;
    case "LINKEDIN_POST_ID": return `The post address in the file is not one irl can read (found ${quoted(found)}).`;
    case "AMBIGUOUS_DATE": return `The date ${quoted(found)} could mean two different days, or does not agree with the rest of the file. Nothing was read.`;
    case "INVALID_COUNT": return `A number in the file is not a plain count (found ${quoted(found)}).`;
    case "TOO_SLOW": return "Reading this file took too long, so irl stopped. Upload the original download, or a shorter date range.";
    case "READER_BUSY": return "irl is reading several other files. Wait a moment and try again.";
    case "BROKEN_XLSX": return "The Excel file is damaged or incomplete. Download it again.";
    case "UNSAFE_XLSX": return "The Excel file is protected, unusually large inside, or built in a way irl does not open. Upload the original download.";
    case "XLSX_FORMULAS": return "The Excel file contains formulas, which the original never does. Upload the original download.";
    case "WRONG_PLATFORM": return `This file is from ${PLATFORM[found ?? ""] ?? "another platform"}. Choose a matching account.`;
    case "NO_HANDLE": return `The chosen account has no handle, so irl cannot check that the file (${quoted(found)}) belongs to it.`;
    case "WRONG_ACCOUNT": return `This file belongs to ${quoted(found)}, not to the chosen account. Choose the matching account, or add it first.`;
    case "NOT_AVAILABLE_YET": return "irl understands this file but cannot store its numbers yet. Nothing was imported.";
    case "READING_IN_FUTURE": return "The download time is in the future. Check the date.";
    case "READING_BEFORE_POST": return `The newest post in this file was published ${at ? formatUtc(at) : "later"}, so the file cannot have been downloaded before that. Check the date.`;
    case "OTHER_READING_TIME": return `This exact file was already imported as downloaded ${at ? formatUtc(at) : "at another time"}. One file is one reading, so nothing was changed.`;
  }
  switch (code) {
    case "INSUFFICIENT_ROLE": return "Only owners and admins can import.";
    case "CONFLICT": return "The preview expired or the data changed. Nothing was imported. Preview the file again.";
    case "NOT_FOUND": return "That account or preview is no longer here. Reload the page.";
    case "UNAUTHENTICATED": return "Please sign in again.";
    case "VALIDATION_ERROR": return "The upload did not arrive in full or the date is not valid. Try again.";
    default: return "The import could not be completed. Try again.";
  }
}

const SKIP: Record<string, [one: string, many: string]> = {
  NOT_A_POST: ["row is not a post (X lists it without a number)", "rows are not posts (X lists them without a number)"],
  COLUMN_COUNT: ["row has the wrong number of columns", "rows have the wrong number of columns"],
  INVALID_POST_ID: ["row has no usable post number", "rows have no usable post number"],
  INVALID_LINK: ["row has no usable link", "rows have no usable link"],
  LINK_MISMATCH: ["row has a link to a different post", "rows have a link to a different post"],
  INVALID_DATE: ["row has an unreadable date", "rows have an unreadable date"],
  DATE_MISMATCH: ["row has a date that does not agree with its post", "rows have a date that does not agree with their post"],
  NOT_LIFETIME: ["row is not a lifetime total", "rows are not lifetime totals"],
  INVALID_ACCOUNT: ["row names no usable account", "rows name no usable account"],
  STORY: ["row is a story", "rows are stories"],
  INVALID_COUNT: ["row has a count that is not a number", "rows have a count that is not a number"],
  NO_COUNTS: ["row has no counts", "rows have no counts"],
  REPEATED_IN_FILE: ["row repeats another row", "rows repeat another row"],
  CONFLICT_IN_FILE: ["row names a post that appears twice with different values", "rows name a post that appears twice with different values"],
  POST_REMOVED: ["post was removed", "posts were removed"],
  NO_PUBLICATION_TIME: ["post has no publication time in irl", "posts have no publication time in irl"],
  PUBLISHED_AFTER_READING: ["post is recorded in irl as published after the download", "posts are recorded in irl as published after the download"],
  DIFFERENT_VALUE: ["post already has a different value for the same moment", "posts already have a different value for the same moment"],
  OTHER_ACCOUNT: ["row belongs to another account", "rows belong to another account"],
};

export function skipText(group: SkipGroup, trackingSince: string): string {
  const many = group.count === 1 ? 0 : 1;
  if (group.reason === "BEFORE_TRACKING") return `${formatCount(group.count)} ${many ? "posts were" : "post was"} published before ${formatUtc(trackingSince)}, when this account's tracking begins`;
  return `${formatCount(group.count)} ${SKIP[group.reason]?.[many] ?? (many ? "rows cannot be used" : "row cannot be used")}`;
}

/** A moment as a local `datetime-local` value. The zone is the reader's own, which is where the file was downloaded. */
export function localInput(at: number): string {
  const time = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}T${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}`;
}
export function localInstant(value: string): string | null {
  const time = new Date(value);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(time.getTime()) ? time.toISOString() : null;
}
