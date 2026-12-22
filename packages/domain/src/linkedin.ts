import { ContractError, SchemaError, type ApiErrorCode, type Availability } from "@ca/contracts";
import { ProviderCallError, type CollectedPostFailure, type CollectedPostMetrics, type CollectorRuntime, type DiscoveryPageResponse } from "./collectors.js";
import { classifyProviderFailure, type ClassifiedFailure } from "./failures.js";
import type { MetricDraft } from "./observations.js";

// LinkedIn contracts for P09, built from public documentation only (docs/evidence/p09-linkedin-research.md).
// Everything here is pure. No function performs a provider call, and the live collector refuses all of them.

export const LINKEDIN_API_VERSION = "202611";
export const LINKEDIN_MAPPER_ID = "linkedin-mapper-v1";

// --- Policy ------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
export const LINKEDIN_PAGE_STAT_RETENTION_DAYS = 365;

export const LINKEDIN_POLICY = Object.freeze({
  version: "linkedin-policy-v1",
  /** No documented retention class covers personal analytics numbers, so they are never stored. */
  storePersonalProfileApiMetrics: false,
  /** The one-year limit below is a cap, not approval. Storage opens only with approved page access (decision 0021). */
  storePageApiMetrics: false,
  pageStatRetentionDays: LINKEDIN_PAGE_STAT_RETENTION_DAYS,
  externalAiOnApiData: false,
  /** r_member_social is closed to new apps. */
  profileDiscovery: false,
  /** rw_organization_admin can write, so it is not requested. */
  requestWriteCapablePageScope: false,
} as const);

export const LINKEDIN_PROFILE_SCOPES: readonly string[] = Object.freeze(["r_basicprofile", "r_member_postAnalytics"]);
export const LINKEDIN_PAGE_SCOPES: readonly string[] = Object.freeze(["r_organization_social"]);

export function linkedInPageStatExpiresAt(observedAt: Date, retentionDays: number = LINKEDIN_PAGE_STAT_RETENTION_DAYS): Date {
  if (Number.isNaN(observedAt.getTime()) || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > LINKEDIN_PAGE_STAT_RETENTION_DAYS) throw new SchemaError();
  return new Date(observedAt.getTime() + retentionDays * DAY_MS);
}

export function isLinkedInPageStatExpired(observedAt: Date, now: Date, retentionDays?: number): boolean {
  if (Number.isNaN(now.getTime())) throw new SchemaError();
  return now.getTime() >= linkedInPageStatExpiresAt(observedAt, retentionDays).getTime();
}

export function mayStoreLinkedInApiMetrics(entity: LinkedInIdentity["entityType"]): boolean {
  return entity === "page" ? LINKEDIN_POLICY.storePageApiMetrics : LINKEDIN_POLICY.storePersonalProfileApiMetrics;
}

export function assertLinkedInExternalAiAllowed(source: "api" | "manual"): void {
  if (source === "api") throw new ContractError("AI_POLICY_BLOCKED");
}

// --- Identity ----------------------------------------------------------------------------------

export interface LinkedInMemberIdentity {
  entityType: "profile";
  identityNamespace: "linkedin.person";
  externalAccountId: `urn:li:person:${string}`;
}
export interface LinkedInOrganizationIdentity {
  entityType: "page";
  identityNamespace: "linkedin.organization";
  externalAccountId: `urn:li:organization:${string}`;
}
export type LinkedInIdentity = LinkedInMemberIdentity | LinkedInOrganizationIdentity;

/** Accepts only a full person URN. A bare id or an organization URN is rejected. */
export function parseLinkedInMember(value: unknown): LinkedInMemberIdentity {
  const id = typeof value === "string" ? /^urn:li:person:([A-Za-z0-9_-]{1,128})$/.exec(value)?.[1] : undefined;
  if (!id) throw new SchemaError();
  return { entityType: "profile", identityNamespace: "linkedin.person", externalAccountId: `urn:li:person:${id}` };
}

/** Accepts only a full organization URN. A bare id or a person URN is rejected. */
export function parseLinkedInOrganization(value: unknown): LinkedInOrganizationIdentity {
  const id = typeof value === "string" ? /^urn:li:organization:([1-9]\d{0,19})$/.exec(value)?.[1] : undefined;
  if (!id) throw new SchemaError();
  return { entityType: "page", identityNamespace: "linkedin.organization", externalAccountId: `urn:li:organization:${id}` };
}

/** The URN keeps its type, so a member and a page with the same id have different keys. */
export function linkedInIdentityKey(identity: LinkedInIdentity): string {
  return `${identity.identityNamespace}|${identity.externalAccountId}`;
}

/** Only share and ugcPost URNs are reportable. Activity ids have no documented mapping. */
export function parseLinkedInPostUrn(value: unknown): string {
  if (typeof value !== "string" || !/^urn:li:(?:share|ugcPost):[1-9]\d{0,19}$/.test(value)) throw new SchemaError();
  return value;
}

// --- Payload helpers ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SchemaError();
  return value as Json;
}

function elements(payload: unknown): Json[] {
  const list = object(payload).elements;
  if (!Array.isArray(list)) throw new SchemaError();
  return list.map(object);
}

function counter(value: unknown, allowNegative = false): string {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^(?:0|-?[1-9]\d{0,18})$/.test(text) || (!allowNegative && text.startsWith("-"))) throw new SchemaError();
  return text;
}

function draft(name: string, value: unknown, allowNegative = false): MetricDraft {
  if (value === undefined || value === null) return { name, availability: "NOT_RETURNED", quality: "EXACT", value: null };
  return { name, availability: "PRESENT", quality: "EXACT", value: counter(value, allowNegative) };
}

// --- Profile post metrics ----------------------------------------------------------------------

/** LinkedIn answers one queryType per request. */
export const LINKEDIN_PROFILE_METRICS = Object.freeze({ IMPRESSION: "impressions", REACTION: "likes", COMMENT: "replies", RESHARE: "reposts" } as const);
export type LinkedInProfileQueryType = keyof typeof LINKEDIN_PROFILE_METRICS;

export interface LinkedInMappedPost extends CollectedPostMetrics {
  mapperId: typeof LINKEDIN_MAPPER_ID;
  /** Member and page counters have different definitions and must not be compared. */
  definitionNamespace: "linkedin.member" | "linkedin.organization";
  mayStore: boolean;
}

/** A metric that was not requested or not answered is NOT_RETURNED, never zero. */
export function mapLinkedInProfilePostMetrics(input: {
  postUrn: string;
  observedAt: Date;
  payloads: Partial<Record<LinkedInProfileQueryType, unknown>>;
}): LinkedInMappedPost {
  const postUrn = parseLinkedInPostUrn(input.postUrn);
  const metrics = (Object.keys(LINKEDIN_PROFILE_METRICS) as LinkedInProfileQueryType[]).map((queryType) => {
    const name = LINKEDIN_PROFILE_METRICS[queryType];
    const payload = input.payloads[queryType];
    if (payload === undefined) return draft(name, undefined);
    const rows = elements(payload);
    if (rows.length > 1) throw new SchemaError();
    const row = rows[0];
    if (!row) return draft(name, undefined);
    // From 202605 metricType is a plain string.
    if (row.metricType !== queryType) throw new SchemaError();
    if (row.targetEntity !== undefined && !Object.values(object(row.targetEntity)).includes(postUrn)) throw new SchemaError();
    return draft(name, row.count);
  });
  return {
    externalPostId: postUrn,
    observationKey: observationKey(postUrn, input.observedAt),
    metrics,
    mapperId: LINKEDIN_MAPPER_ID,
    definitionNamespace: "linkedin.member",
    mayStore: mayStoreLinkedInApiMetrics("profile"),
  };
}

function observationKey(postUrn: string, observedAt: Date): string {
  if (Number.isNaN(observedAt.getTime())) throw new SchemaError();
  return `${LINKEDIN_MAPPER_ID}:${postUrn}:${observedAt.toISOString()}`;
}

// --- Page share statistics ---------------------------------------------------------------------

/**
 * Posts LinkedIn leaves out come back with every metric NOT_RETURNED: an omission may mean zero, an old post
 * or a wrong URN. Counters are passed through as reported, so a later decrease is preserved.
 */
export function mapLinkedInPageShareStatistics(input: { organizationUrn: string; postUrns: string[]; observedAt: Date; payload: unknown }): LinkedInMappedPost[] {
  const organization = parseLinkedInOrganization(input.organizationUrn).externalAccountId;
  const requested = new Set(input.postUrns.map(parseLinkedInPostUrn));
  const found = new Map<string, Json>();
  for (const row of elements(input.payload)) {
    if (row.organizationalEntity !== organization) throw new SchemaError();
    const urn = parseLinkedInPostUrn(row.share ?? row.ugcPost);
    if (!requested.has(urn) || found.has(urn)) throw new SchemaError();
    found.set(urn, object(row.totalShareStatistics));
  }
  return [...requested].map((urn) => {
    const stats = found.get(urn) ?? {};
    return {
      externalPostId: urn,
      observationKey: observationKey(urn, input.observedAt),
      metrics: [
        draft("impressions", stats.impressionCount),
        // LinkedIn documents that likeCount can be negative after a sponsored like is removed.
        draft("likes", stats.likeCount, true),
        draft("replies", stats.commentCount),
        draft("reposts", stats.shareCount),
      ],
      mapperId: LINKEDIN_MAPPER_ID,
      definitionNamespace: "linkedin.organization",
      mayStore: mayStoreLinkedInApiMetrics("page"),
    };
  });
}

// --- Discovery ---------------------------------------------------------------------------------

export function discoverLinkedInProfilePosts(): never {
  throw new ContractError("CAPABILITY_UNAVAILABLE");
}

export const LINKEDIN_DISCOVERY_MAX_PAGES = 20;
/** Rows read again at the start of each next page. LinkedIn pages by index, so a deletion moves later posts forward. */
export const LINKEDIN_DISCOVERY_OVERLAP = 50;

/**
 * Serializable progress for one page's discovery pass. Every pass starts at index 0 and reads the whole list.
 * INCOMPLETE means the end was reached but a post may have been skipped on the way: a new pass is needed.
 */
export interface LinkedInDiscoveryCheckpoint {
  mapperId: typeof LINKEDIN_MAPPER_ID;
  organizationUrn: string;
  /** Compared with the publication time. */
  cutoff: string;
  /** The `start` to send next. It lies before the provider's own next index by the overlap. */
  nextStart: number;
  /** The oldest row read so far. The next page must reach back to it. */
  anchor: { urn: string; createdAt: number } | null;
  /** False once two pages could not be shown to join up. */
  contiguous: boolean;
  pagesRead: number;
  status: "RUNNING" | "PAGE_BOUND" | "COMPLETE" | "INCOMPLETE";
}

export function startLinkedInDiscovery(organizationUrn: string, cutoff: Date): LinkedInDiscoveryCheckpoint {
  if (Number.isNaN(cutoff.getTime())) throw new SchemaError();
  return {
    mapperId: LINKEDIN_MAPPER_ID, organizationUrn: parseLinkedInOrganization(organizationUrn).externalAccountId, cutoff: cutoff.toISOString(),
    nextStart: 0, anchor: null, contiguous: true, pagesRead: 0, status: "RUNNING",
  };
}

/** Validates a stored checkpoint. A pass stopped by the page bound continues with a fresh page allowance. */
export function resumeLinkedInDiscovery(stored: unknown, organizationUrn: string): LinkedInDiscoveryCheckpoint {
  const value = object(stored);
  const natural = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  const { nextStart, pagesRead, status, cutoff, contiguous } = value;
  if (value.mapperId !== LINKEDIN_MAPPER_ID || value.organizationUrn !== parseLinkedInOrganization(organizationUrn).externalAccountId) throw new SchemaError();
  if (!natural(nextStart) || !natural(pagesRead) || typeof cutoff !== "string" || Number.isNaN(Date.parse(cutoff)) || typeof contiguous !== "boolean") throw new SchemaError();
  if (status !== "RUNNING" && status !== "PAGE_BOUND" && status !== "COMPLETE" && status !== "INCOMPLETE") throw new SchemaError();
  const anchor = value.anchor === null ? null : object(value.anchor);
  return {
    mapperId: LINKEDIN_MAPPER_ID,
    organizationUrn: value.organizationUrn as string,
    cutoff,
    nextStart,
    anchor: anchor && { urn: parseLinkedInPostUrn(anchor.urn), createdAt: epoch(anchor.createdAt).getTime() },
    contiguous,
    pagesRead: status === "PAGE_BOUND" ? 0 : pagesRead,
    status: status === "PAGE_BOUND" ? "RUNNING" : status,
  };
}

function epoch(value: unknown): Date {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > 8.64e15) throw new SchemaError();
  return new Date(value);
}

function nextStart(payload: Json): number | null {
  if (payload.paging === undefined) return null;
  const links = object(payload.paging).links;
  if (links === undefined) return null;
  if (!Array.isArray(links)) throw new SchemaError();
  const next = links.map(object).find((link) => link.rel === "next");
  if (!next) return null;
  const start = typeof next.href === "string" ? /[?&]start=(\d{1,9})(?:&|$)/.exec(next.href)?.[1] : undefined;
  if (start === undefined) throw new SchemaError();
  return Number(start);
}

type Row = { urn: string; createdAt: number };

/** True when nothing can lie unread between the anchor and this page. The list is sorted by creation time, newest first. */
function joins(checkpoint: LinkedInDiscoveryCheckpoint, rows: Row[]): boolean {
  if (rows.some((row, index) => index > 0 && row.createdAt > rows[index - 1]!.createdAt)) return false;
  if (checkpoint.nextStart === 0) return true;
  const { anchor } = checkpoint;
  const first = rows[0];
  // The order of posts created in the same millisecond is not documented, so an equal time proves nothing.
  return anchor !== null && first !== undefined && (first.createdAt > anchor.createdAt || rows.some((row) => row.urn === anchor.urn));
}

/**
 * Maps one /rest/posts page read with sortBy=CREATED at checkpoint.nextStart. A short or empty page with a
 * next link is not the end. A next link that does not move forward throws and leaves the checkpoint unchanged.
 *
 * The cutoff is the publication time. The list is sorted by creation time and a post can be published long after it
 * was created, so an old creation time never ends the pass: only the end of the list does.
 */
export function mapLinkedInPageDiscovery(input: { checkpoint: LinkedInDiscoveryCheckpoint; observedAt: Date; payload: unknown; maxPages?: number }): {
  posts: DiscoveryPageResponse["posts"];
  sponsoredSkipped: number;
  /** Created before the cutoff and returned without a publication time, so the cutoff cannot be applied. Not collected. */
  publicationUnknown: string[];
  checkpoint: LinkedInDiscoveryCheckpoint;
} {
  const { checkpoint } = input;
  const maxPages = input.maxPages ?? LINKEDIN_DISCOVERY_MAX_PAGES;
  if (checkpoint.status !== "RUNNING" || checkpoint.pagesRead >= maxPages) throw new SchemaError();
  const cutoff = Date.parse(checkpoint.cutoff);
  const posts = new Map<string, DiscoveryPageResponse["posts"][number]>();
  const rows: Row[] = [];
  const publicationUnknown = new Set<string>();
  let sponsoredSkipped = 0;
  for (const row of elements(input.payload)) {
    const urn = parseLinkedInPostUrn(row.id);
    if (row.author !== checkpoint.organizationUrn) throw new SchemaError();
    const createdAt = epoch(row.createdAt).getTime();
    rows.push({ urn, createdAt });
    // DRAFT, PUBLISH_REQUESTED and PUBLISH_FAILED are not published. A later pass finds the post once it is.
    if (row.lifecycleState !== undefined && row.lifecycleState !== "PUBLISHED") continue;
    // publishedAt is documented as optional. Without it, a creation after the cutoff still means a publication after it.
    const publishedAt = row.publishedAt === undefined || row.publishedAt === null ? null : epoch(row.publishedAt);
    if (publishedAt && publishedAt.getTime() < cutoff) continue;
    const ad = row.adContext === undefined || row.adContext === null ? {} : object(row.adContext);
    if (ad.isDsc === true || typeof ad.dscAdAccount === "string") {
      sponsoredSkipped += 1;
      continue;
    }
    if (!publishedAt && createdAt < cutoff) {
      publicationUnknown.add(urn);
      continue;
    }
    const commentary = typeof row.commentary === "string" && row.commentary.trim() !== "";
    posts.set(urn, {
      externalPostId: urn,
      publishedAt,
      kind: row.reshareContext && !commentary ? "repost" : "post",
      observationKey: observationKey(urn, input.observedAt),
      metrics: [],
    });
  }
  const next = nextStart(object(input.payload));
  if (next !== null && next <= checkpoint.nextStart) throw new SchemaError();
  const contiguous = checkpoint.contiguous && joins(checkpoint, rows);
  const pagesRead = checkpoint.pagesRead + 1;
  // At most half a step back, so a small page still moves forward.
  const overlap = next === null ? 0 : Math.min(LINKEDIN_DISCOVERY_OVERLAP, Math.floor((next - checkpoint.nextStart) / 2));
  return {
    posts: [...posts.values()],
    sponsoredSkipped,
    publicationUnknown: [...publicationUnknown],
    checkpoint: {
      ...checkpoint,
      pagesRead,
      contiguous,
      anchor: rows.at(-1) ?? checkpoint.anchor,
      nextStart: next === null ? checkpoint.nextStart : next - overlap,
      status: next === null ? (contiguous ? "COMPLETE" : "INCOMPLETE") : pagesRead >= maxPages ? "PAGE_BOUND" : "RUNNING",
    },
  };
}

// --- Page role and failures --------------------------------------------------------------------

/** Statistics need an APPROVED ADMINISTRATOR. The docs name the page under either of two fields. */
export function hasApprovedLinkedInPageRole(payload: unknown, input: { organizationUrn: string; memberUrn: string }): boolean {
  const organization = parseLinkedInOrganization(input.organizationUrn).externalAccountId;
  const member = parseLinkedInMember(input.memberUrn).externalAccountId;
  return elements(payload).some((row) => (row.organization ?? row.organizationTarget) === organization
    && row.roleAssignee === member && row.role === "ADMINISTRATOR" && row.state === "APPROVED");
}

/** Throws the same 403 a provider refusal would, so role loss takes the permission path. */
export function assertLinkedInPageRole(payload: unknown, input: { organizationUrn: string; memberUrn: string }): void {
  if (!hasApprovedLinkedInPageRole(payload, input)) throw new ProviderCallError(403);
}

export function parseLinkedInRetryAfter(header: string | null | undefined, now: Date): number | null {
  const text = header?.trim();
  if (!text) return null;
  if (/^\d{1,9}$/.test(text)) return Number(text);
  const at = /^[A-Za-z]{3}, /.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now.getTime()) / 1000));
}

export interface LinkedInFailure {
  code: ApiErrorCode;
  /** Recorded on the affected metrics; no failure produces a zero. */
  availability: Exclude<Availability, "PRESENT">;
  classified: ClassifiedFailure;
}

/**
 * Only a 404 for a post means the post was deleted. Only a 401 asks for a new sign-in: LinkedIn documents 403 as a
 * missing permission or page role, which signing in again does not restore. A 400 or 426 (inactive API version) gets
 * the same answer every time, so it is not reported as a passing outage.
 */
export function mapLinkedInFailure(error: unknown, target: "post" | "account"): LinkedInFailure {
  if (error instanceof SchemaError) return { code: "SERVICE_UNAVAILABLE", availability: "FETCH_ERROR", classified: classifyProviderFailure({ status: 502 }) };
  if (error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE") return { code: error.code, availability: "UNSUPPORTED", classified: classifyProviderFailure({ status: 422 }) };
  if (!(error instanceof ProviderCallError)) throw error;
  const classified = classifyProviderFailure({ status: error.status, retryAfterSeconds: error.retryAfterSeconds });
  if (error.status === 401) return { code: "REAUTH_REQUIRED", availability: "PERMISSION_DENIED", classified };
  if (error.status === 403) return { code: "CAPABILITY_UNAVAILABLE", availability: "PERMISSION_DENIED", classified: { ...classified, connectionStatus: null } };
  if (error.status === 429) return { code: "PROVIDER_RATE_LIMITED", availability: "FETCH_ERROR", classified };
  if (error.status === 404) {
    return { code: "NOT_FOUND", availability: "FETCH_ERROR", classified: target === "post" ? classified : classifyProviderFailure({ status: 422 }) };
  }
  if (error.status === 422) return { code: "CAPABILITY_UNAVAILABLE", availability: "UNSUPPORTED", classified };
  // The request was refused, which says nothing about the metric itself.
  if (classified.kind === "UNSUPPORTED") return { code: "CAPABILITY_UNAVAILABLE", availability: "FETCH_ERROR", classified };
  return { code: "SERVICE_UNAVAILABLE", availability: "FETCH_ERROR", classified };
}

export function linkedInPostFailure(postUrn: string, error: unknown): CollectedPostFailure {
  return { externalPostId: parseLinkedInPostUrn(postUrn), error: mapLinkedInFailure(error, "post").code === "NOT_FOUND" ? "NOT_FOUND" : "FETCH_ERROR" };
}

// --- Live collector ----------------------------------------------------------------------------

function refuse(): never {
  throw new ContractError("CAPABILITY_UNAVAILABLE");
}

/** Refuses every call until LinkedIn approves access. It holds no client and has no publishing method. */
export const LIVE_LINKEDIN_COLLECTOR: CollectorRuntime = Object.freeze({
  adapterVersion: "linkedin-oauth-v1",
  definition: Object.freeze({
    id: "linkedin-read-v1",
    platform: "linkedin" as const,
    adapterVersion: "linkedin-oauth-v1",
    capabilityVersion: "linkedin-access-pending-v1",
    policyVersion: LINKEDIN_POLICY.version,
    authorization: Object.freeze({ grant: "oauth_pkce" as const, permissions: Object.freeze([]) as unknown as string[] }),
    discovery: null,
    postMetrics: Object.freeze({ supported: false, fields: Object.freeze([]) as unknown as string[] }),
    accountMetrics: Object.freeze({ supported: false, fields: Object.freeze([]) as unknown as string[] }),
    replies: null,
    limits: Object.freeze({ batchSize: 1, maxPageSize: 100 }),
  }),
  available: false,
  pricingVersion: "unverified",
  estimateUnits: () => refuse(),
  discoverPage: async () => refuse(),
  fetchPostMetrics: async () => refuse(),
  fetchAccountMetrics: async () => refuse(),
});
