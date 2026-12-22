import type { Availability } from "@ca/contracts";
import { ProviderCallError, type DiscoveryPageResponse } from "./collectors.js";
import type { MetricDraft } from "./observations.js";

// Pure mapping for Instagram professional accounts. Built from documentation only; no authenticated evidence yet.
export const INSTAGRAM_MAX_DELAY_MS = 48 * 60 * 60 * 1000;
export const INSTAGRAM_MEDIA_RETENTION_YEARS = 2;
export const INSTAGRAM_DISCOVERY_FIELDS: readonly string[] = ["id", "media_type", "media_product_type", "permalink", "timestamp", "username"];

export type InstagramMediaKind = "FEED" | "REELS" | "STORY";
export type InstagramLoginRoute = "unified" | "facebook_login" | "instagram_login";

export interface InstagramMetricDefinition {
  key: string;
  /** Short name used in MetricDraft. */
  name: string;
  providerField: string;
  label: string;
  request: "core" | "supplemental";
  /** Meta's own estimate; separate from irl's APPROXIMATE quality. */
  estimated: boolean;
  inDevelopment: boolean;
}

function metric(name: string, providerField: string, label: string, options: Partial<Pick<InstagramMetricDefinition, "request" | "estimated" | "inDevelopment">> = {}): InstagramMetricDefinition {
  return { key: `instagram.${name}.cumulative`, name, providerField, label, request: "core", estimated: false, inDevelopment: false, ...options };
}

export const INSTAGRAM_MEDIA_METRICS: readonly InstagramMetricDefinition[] = [
  metric("views", "views", "Views", { inDevelopment: true }),
  metric("reach", "reach", "Reach (estimated)", { estimated: true }),
  metric("likes", "likes", "Likes"),
  metric("comments", "comments", "Comments"),
  metric("shares", "shares", "Shares"),
  metric("saves", "saved", "Saves"),
  metric("total_interactions", "total_interactions", "Interactions (Meta total)", { inDevelopment: true }),
  metric("viewers", "viewers", "Viewers (estimated)", { request: "supplemental", estimated: true }),
  metric("reposts", "reposts", "Reposts", { request: "supplemental" }),
];

export const INSTAGRAM_DEPRECATED_METRICS: readonly string[] = [
  "impressions", "plays", "clips_replays_count", "ig_reels_aggregated_all_plays_count", "video_views", "engagement",
  "carousel_album_engagement", "carousel_album_impressions", "carousel_album_reach", "carousel_album_saved", "carousel_album_video_views",
  "taps_forward", "taps_back", "exits",
];

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** An unreadable provider body is retried as a transient failure, never read as empty data. */
function malformed(): never {
  throw new ProviderCallError(502);
}

export type InstagramEligibility =
  | { eligible: true; kind: "BUSINESS" | "CREATOR" }
  | { eligible: false; reason: "PERSONAL_ACCOUNT" | "UNKNOWN_ACCOUNT_TYPE" | "PROFESSIONAL_STATUS_LOST" };

export function instagramEligibility(accountType: unknown, previouslyEligible = false): InstagramEligibility {
  const type = typeof accountType === "string" ? accountType.trim().toUpperCase() : "";
  if (type === "BUSINESS") return { eligible: true, kind: "BUSINESS" };
  if (type === "CREATOR" || type === "MEDIA_CREATOR") return { eligible: true, kind: "CREATOR" };
  if (type === "PERSONAL") return { eligible: false, reason: previouslyEligible ? "PROFESSIONAL_STATUS_LOST" : "PERSONAL_ACCOUNT" };
  return { eligible: false, reason: "UNKNOWN_ACCOUNT_TYPE" };
}

export function instagramMetricFields(kind: InstagramMediaKind, route: InstagramLoginRoute = "unified"): { core: string[]; supplemental: string[] } {
  if (kind === "STORY") return { core: [], supplemental: [] };
  const fields = (request: "core" | "supplemental") => INSTAGRAM_MEDIA_METRICS.filter((item) => item.request === request).map((item) => item.providerField);
  return { core: fields("core"), supplemental: route === "instagram_login" ? [] : fields("supplemental") };
}

export type InstagramExclusion = "STORY" | "UNSUPPORTED_MEDIA" | "NOT_OWNED" | "BEFORE_CUTOFF";

export interface InstagramDiscoveryResult {
  page: DiscoveryPageResponse;
  /** Null kind means Meta omitted media_product_type for a video, so feed and reel cannot be told apart. */
  media: Array<{ externalPostId: string; kind: "FEED" | "REELS" | null; permalink: string | null }>;
  excluded: Array<{ externalPostId: string; reason: InstagramExclusion }>;
}

export function mapInstagramDiscoveryPage(payload: unknown, input: {
  username: string;
  observedAt: Date;
  cutoff: Date | null;
  requestedCursor: string | null;
  seenCursors?: ReadonlySet<string>;
}): InstagramDiscoveryResult {
  if (isRecord(payload) && payload.error !== undefined) throw instagramCallError({ httpStatus: 400, body: payload });
  if (!isRecord(payload) || !Array.isArray(payload.data)) malformed();
  const posts: DiscoveryPageResponse["posts"] = [];
  const media: InstagramDiscoveryResult["media"] = [];
  const excluded: InstagramDiscoveryResult["excluded"] = [];
  const seen = new Set<string>();
  let older = 0;
  for (const item of payload.data as unknown[]) {
    if (!isRecord(item)) malformed();
    const id = text(item.id);
    const stamp = text(item.timestamp);
    if (!id || !stamp) malformed();
    const publishedAt = new Date(stamp.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    if (Number.isNaN(publishedAt.getTime())) malformed();
    const beforeCutoff = input.cutoff !== null && publishedAt.getTime() < input.cutoff.getTime();
    if (beforeCutoff) older += 1;
    if (seen.has(id)) continue;
    seen.add(id);
    const reason = exclusion(item, input.username) ?? (beforeCutoff ? "BEFORE_CUTOFF" : null);
    if (reason) {
      excluded.push({ externalPostId: id, reason });
      continue;
    }
    const product = item.media_product_type;
    const kind = product === "REELS" ? "REELS" : product === "FEED" || item.media_type !== "VIDEO" ? "FEED" : null;
    media.push({ externalPostId: id, kind, permalink: text(item.permalink) });
    posts.push({ externalPostId: id, publishedAt, kind: "post", observationKey: `instagram:discovery:${id}:${input.observedAt.toISOString()}`, metrics: [] });
  }
  // One out-of-order old item does not end the pass; a whole page older than the cutoff does.
  const pastCutoff = payload.data.length > 0 && older === payload.data.length;
  const nextCursor = readCursor(payload.paging, input.requestedCursor, input.seenCursors);
  return { page: { observedAt: input.observedAt, posts, nextCursor: pastCutoff ? null : nextCursor, reportedUnits: null }, media, excluded };
}

function exclusion(item: Json, username: string): InstagramExclusion | null {
  if (item.media_product_type === "STORY") return "STORY";
  const product = item.media_product_type;
  if (product !== undefined && product !== "FEED" && product !== "REELS") return "UNSUPPORTED_MEDIA";
  if (item.media_type !== "IMAGE" && item.media_type !== "VIDEO" && item.media_type !== "CAROUSEL_ALBUM") return "UNSUPPORTED_MEDIA";
  // Unproven ownership is excluded, so discovery must request username.
  return text(item.username)?.toLowerCase() === username.toLowerCase() ? null : "NOT_OWNED";
}

/** `next` only signals that more pages exist. Its URL is never returned or followed. */
function readCursor(paging: unknown, requested: string | null, seen: ReadonlySet<string> | undefined): string | null {
  if (paging === undefined || paging === null) return null;
  if (!isRecord(paging)) malformed();
  if (paging.next === undefined || paging.next === null) return null;
  const after = isRecord(paging.cursors) ? text(paging.cursors.after) : null;
  if (!after || !/^[A-Za-z0-9_\-=+/%.]+$/.test(after)) malformed();
  if (after === requested || seen?.has(after)) malformed();
  return after;
}

export interface InstagramMetricMetadata {
  key: string;
  providerField: string;
  label: string;
  estimated: boolean;
  inDevelopment: boolean;
  /** The value may describe any moment from here to observedAt. */
  delayedSince: Date;
  providerDefinition: string | null;
}

export interface InstagramInsightsResult {
  metrics: MetricDraft[];
  metadata: Record<string, InstagramMetricMetadata>;
  deprecatedReturned: string[];
  unexpectedReturned: string[];
}

/** `requested` holds provider field names. `failure` states why a whole request returned no data. */
export function mapInstagramInsights(payload: unknown, input: {
  kind: InstagramMediaKind;
  requested: readonly string[];
  observedAt: Date;
  publishedAt: Date | null;
  failure?: Exclude<Availability, "PRESENT">;
}): InstagramInsightsResult {
  let failure = input.failure ?? null;
  let entries: unknown[] = [];
  if (!failure) {
    if (isRecord(payload) && payload.error !== undefined) {
      const classified = classifyInstagramError({ httpStatus: 400, body: payload });
      if (classified.reason !== "NOT_ENOUGH_VIEWERS") throw new ProviderCallError(classified.status);
      failure = "NOT_RETURNED";
    } else if (isRecord(payload) && Array.isArray(payload.data)) entries = payload.data;
    else malformed();
  }
  const returned = new Map<string, Json[]>();
  for (const entry of entries) {
    const name = isRecord(entry) ? text(entry.name) : null;
    if (!isRecord(entry) || !name) malformed();
    returned.set(name, [...(returned.get(name) ?? []), entry]);
  }
  const expiry = input.publishedAt ? new Date(input.publishedAt) : null;
  expiry?.setUTCFullYear(expiry.getUTCFullYear() + INSTAGRAM_MEDIA_RETENTION_YEARS);
  const absent: Availability = expiry && expiry.getTime() < input.observedAt.getTime() ? "WINDOW_EXPIRED" : "NOT_RETURNED";
  const metrics: MetricDraft[] = [];
  const metadata: Record<string, InstagramMetricMetadata> = {};
  for (const definition of INSTAGRAM_MEDIA_METRICS) {
    if (!input.requested.includes(definition.providerField)) continue;
    const found = returned.get(definition.providerField) ?? [];
    metrics.push(input.kind === "STORY"
      ? missing(definition.name, "UNSUPPORTED")
      : failure ? missing(definition.name, failure) : draft(definition.name, found, absent));
    metadata[definition.name] = {
      key: definition.key,
      providerField: definition.providerField,
      label: definition.label,
      estimated: definition.estimated,
      inDevelopment: definition.inDevelopment,
      delayedSince: new Date(input.observedAt.getTime() - INSTAGRAM_MAX_DELAY_MS),
      providerDefinition: text(found[0]?.description),
    };
  }
  const names = [...returned.keys()];
  const deprecatedReturned = names.filter((name) => INSTAGRAM_DEPRECATED_METRICS.includes(name));
  return {
    metrics,
    metadata,
    deprecatedReturned,
    unexpectedReturned: names.filter((name) => !input.requested.includes(name) && !deprecatedReturned.includes(name)),
  };
}

function missing(name: string, availability: Availability): MetricDraft {
  return { name, availability, quality: "EXACT", value: null };
}

function draft(name: string, entries: Json[], absent: Availability): MetricDraft {
  const entry = entries[0];
  if (!entry) return missing(name, absent);
  const invalid: MetricDraft = { name, availability: "FETCH_ERROR", quality: "INVALID", value: null };
  if (entries.length > 1 || (entry.period !== undefined && entry.period !== "lifetime")) return invalid;
  if (Array.isArray(entry.values) && entry.values.length > 1) return invalid;
  const holder: unknown = Array.isArray(entry.values) && entry.values.length === 1 ? entry.values[0] : entry.total_value;
  const value = isRecord(holder) ? holder.value : undefined;
  if (value === undefined || value === null) return missing(name, absent);
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalid;
  return { name, availability: "PRESENT", quality: "EXACT", value: String(value) };
}

export type InstagramFailureReason =
  | "THROTTLED" | "TOKEN_EXPIRED" | "PERMISSION_LOST" | "PROFESSIONAL_STATUS_LOST"
  | "MEDIA_UNAVAILABLE" | "NOT_ENOUGH_VIEWERS" | "UNSUPPORTED_REQUEST" | "TRANSIENT";

// 80002 is in the P10 research; the general Graph codes here and code 190 still need a real response to confirm.
const THROTTLE_CODES = new Set([4, 17, 32, 613, 80002]);

/** `status` is the one classifyProviderFailure understands, not necessarily the HTTP status Meta sent. */
export function classifyInstagramError(input: { httpStatus: number; body: unknown }): { reason: InstagramFailureReason; status: number } {
  const error = isRecord(input.body) && isRecord(input.body.error) ? input.body.error : {};
  const code = typeof error.code === "number" ? error.code : null;
  const message = (text(error.message) ?? "").toLowerCase();
  if (input.httpStatus === 429 || (code !== null && THROTTLE_CODES.has(code))) return { reason: "THROTTLED", status: 429 };
  if (code === 190) return { reason: "TOKEN_EXPIRED", status: 401 };
  // Code 10 covers three different conditions, so the message decides.
  if (code === 10 && message.includes("not enough viewers")) return { reason: "NOT_ENOUGH_VIEWERS", status: 422 };
  if (code === 10 && message.includes("not business or creator")) return { reason: "PROFESSIONAL_STATUS_LOST", status: 403 };
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) return { reason: "PERMISSION_LOST", status: 403 };
  if (code === 1 || code === 2 || error.is_transient === true || input.httpStatus >= 500) return { reason: "TRANSIENT", status: 503 };
  // Meta may answer the same way for removed media and for lost access, so this never reports a deletion.
  if ((code === 100 && error.error_subcode === 33) || input.httpStatus === 404) return { reason: "MEDIA_UNAVAILABLE", status: 422 };
  if (code === 100) return { reason: "UNSUPPORTED_REQUEST", status: 422 };
  if (input.httpStatus === 401) return { reason: "TOKEN_EXPIRED", status: 401 };
  if (input.httpStatus === 403) return { reason: "PERMISSION_LOST", status: 403 };
  return { reason: "TRANSIENT", status: 503 };
}

export function instagramCallError(input: { httpStatus: number; body: unknown; retryAfterSeconds?: number | null }): ProviderCallError {
  const { status } = classifyInstagramError(input);
  return new ProviderCallError(status, status === 429 ? input.retryAfterSeconds ?? null : null);
}
