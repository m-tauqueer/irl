import { ContractError, POST_COUNTERS, SchemaError } from "@ca/contracts";
import type { MetricDraft } from "./observations.js";

/** What people type or paste: counts, times, handles and posts. Anything that could mean two things is refused. */
const EXACT = /^(?:0|[1-9]\d{0,18})$/;
/** 1,204 and 12,345,678. Not 1,2 or 1.204, which may be decimals, and not 01,204. */
const GROUPED = /^[1-9]\d{0,2}(?:,\d{3})+$/;
const APPROXIMATE = /^\d{1,6}(?:\.\d{1,3})?[KMB]$/i;

/** Blank is missing (never zero); an integer is exact; `1.2K` is an approximate display. */
export function parseCount(raw: string, name: string): MetricDraft {
  const typed = raw.trim();
  if (typed === "") return { name, availability: "NOT_RETURNED", quality: "EXACT", value: null };
  const value = GROUPED.test(typed) ? typed.replaceAll(",", "") : typed;
  if (EXACT.test(value) && BigInt(value) <= 9223372036854775807n) return { name, availability: "PRESENT", quality: "EXACT", value };
  // The suffix is normalised so `1.2k` and `1.2K` are the same declared display.
  if (APPROXIMATE.test(value)) return { name, availability: "PRESENT", quality: "APPROXIMATE", display: value.toUpperCase() };
  throw new SchemaError();
}

/** Counts from a form or request. A field that is absent is not mentioned; one that is there and blank is missing. */
export function readCounts(values: Record<string, unknown>, names: readonly string[] = POST_COUNTERS): MetricDraft[] {
  return names.flatMap((name) => {
    const raw = values[name];
    if (raw === undefined || raw === null) return [];
    if (typeof raw !== "string" || raw.length > 40) throw new ContractError("VALIDATION_ERROR", { reason: "INVALID_COUNT", metric: name });
    try { return [parseCount(raw, name)]; } catch { throw new ContractError("VALIDATION_ERROR", { reason: "INVALID_COUNT", metric: name }); }
  });
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

/** An ISO 8601 instant with a zone. Impossible calendar values (Feb 30, 24:00) are rejected, never rolled over. */
export function parseInstant(raw: string): Date | null {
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
  return new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second, millis) - sign * (offsetHours * 60 + offsetMinutes) * 60_000);
}

export const POST_NAME_MAX = 120;
export const POST_TEXT_MAX = 4000;
const URL_MAX = 500;
/** Sites whose post addresses need no query; what follows the "?" only says how the link was shared. */
const POST_HOST = /(?:^|\.)(?:x|twitter|instagram|linkedin)\.com$/i;

/** A web address as it is stored: http or https only, without a login, fragment or sharing marks. */
export function cleanPostUrl(raw: string): string {
  const typed = raw.trim();
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { throw new ContractError("VALIDATION_ERROR", { reason: "INVALID_LINK" }); }
  if (/\s/.test(typed) || !url.hostname.includes(".") || url.username || url.password || typed.length > URL_MAX) throw new ContractError("VALIDATION_ERROR", { reason: "INVALID_LINK" });
  url.hash = "";
  if (POST_HOST.test(url.hostname)) url.search = "";
  return url.toString();
}

export interface PostReference { name: string; url: string | null; text: string | null }

/** One field takes a link or the text of a post. The name shown in lists comes from it. */
export function readPostReference(raw: string): PostReference {
  const typed = raw.trim();
  if (!typed) throw new ContractError("VALIDATION_ERROR", { reason: "POST_MISSING" });
  if (/^https?:\/\/\S+$/i.test(typed) || /^(?:[a-z0-9-]+\.)?(?:x|twitter|instagram|linkedin)\.com\/\S+$/i.test(typed)) {
    const url = cleanPostUrl(typed);
    const { hostname, pathname, search } = new URL(url);
    return { url, text: null, name: `${hostname.replace(/^www\./, "")}${pathname.replace(/\/$/, "")}${search}`.slice(0, POST_NAME_MAX) };
  }
  if (typed.length > POST_TEXT_MAX) throw new ContractError("VALIDATION_ERROR", { reason: "TEXT_TOO_LONG", limit: POST_TEXT_MAX });
  const line = typed.replace(/\s+/g, " ");
  const characters = Array.from(line);
  return { url: null, text: typed, name: characters.length <= 80 ? line : `${characters.slice(0, 80).join("").replace(/\s\S*$/, "")}…` };
}

/** When each platform opened. An earlier publish time is a typing error, not an old post. */
const PLATFORM_OPENED: Record<string, string> = { x: "2006-03-21T00:00:00.000Z", linkedin: "2003-05-05T00:00:00.000Z", instagram: "2010-10-06T00:00:00.000Z", reddit: "2005-06-23T00:00:00.000Z" };
export const earliestPublication = (platform: string): Date => new Date(PLATFORM_OPENED[platform] ?? "2003-01-01T00:00:00.000Z");

const PLATFORM_HOST: Record<string, RegExp> = {
  x: /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?(?:x|twitter)\.com(?:\/|$)/i,
  instagram: /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?instagram\.com(?:\/|$)/i,
  linkedin: /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com(?:\/|$)/i,
};
const HANDLE: Record<string, RegExp> = { x: /^[A-Za-z0-9_]{1,15}$/, instagram: /^[A-Za-z0-9._]{1,30}$/ };
/** First parts of an address that are pages of the site, not people. */
const SITE_PAGES = new Set(["home", "i", "explore", "search", "intent", "share", "hashtag", "settings", "notifications", "messages", "login", "p", "reel", "reels", "stories", "tv", "accounts", "direct"]);

/**
 * A pasted profile address or @name as a plain handle. LinkedIn keeps the short address, because it says whether it is
 * a person or a page. Other text stays as typed: a handle is a label and proves nothing (decision 0007).
 */
export function cleanHandle(platform: string, raw: string): string {
  const typed = raw.trim();
  const refuse = (reason: string): never => { throw new ContractError("VALIDATION_ERROR", { reason }); };
  const site = Object.keys(PLATFORM_HOST).find((name) => PLATFORM_HOST[name]!.test(typed));
  if (site ? site !== platform : /^https?:\/\//i.test(typed)) refuse("WRONG_PLATFORM");
  if (!site) return typed.replace(/^@+\s*/, "") || refuse("NOT_A_PROFILE");
  const parts = typed.replace(PLATFORM_HOST[site]!, "").split(/[?#]/)[0]!.split("/").filter(Boolean);
  if (site === "linkedin") {
    const kind = parts[0]?.toLowerCase();
    return (kind === "in" || kind === "company") && parts[1] ? `linkedin.com/${kind}/${parts[1]}` : refuse("NOT_A_PROFILE");
  }
  const handle = parts[0]?.replace(/^@/, "") ?? "";
  return HANDLE[site]!.test(handle) && !SITE_PAGES.has(handle.toLowerCase()) ? handle : refuse("NOT_A_PROFILE");
}
