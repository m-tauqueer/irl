import { ContractError } from "@ca/contracts";
import {
  ProviderAnswerError, ProviderCallError, ProviderNotSentError,
  type CollectorRuntime, type CollectorSession, type EvidenceMetering, type IdentityEvidenceAdapter, type ProviderResponseMeta, type SpendingRule,
} from "./collectors.js";
import type { MetricDraft } from "./observations.js";

// The live X read path (P00.S02, decision 0023). Exactly two requests exist, both for the login's own account:
//   GET /2/users/me and GET /2/users/{id}/tweets
// There is no write, search, lookup or follower-list request. Shapes: https://docs.x.com, read on 2026-12-22.

export const X_ADAPTER_VERSION = "x-oauth-pkce-v1";
export const X_LOGIN_PENDING = "x-login-pending-v1";
export const X_OWN_READS = "x-own-reads-v1";

/** One unit is a thousandth of a US dollar at the published standard rate: a user is $0.010, a post $0.005. */
export const X_PRICING_VERSION = "x-standard-2026-12-22";
export const X_USER_UNITS = 10n;
export const X_POST_UNITS = 5n;
const PAGE_SIZE = 5;
/** The protocol's two passes: twice one user and five posts, US$0.07. */
export const X_PROTOCOL_UNITS = 2n * (X_USER_UNITS + BigInt(PAGE_SIZE) * X_POST_UNITS);
/** The most this release can ever spend on X, whatever is recorded: the protocol once more, for a reconnect or a lost answer. */
export const X_MAX_UNITS = 2n * X_PROTOCOL_UNITS;

const SPENDING: SpendingRule = { freeGrantOnly: true, maxInstallationUnits: X_MAX_UNITS, stopOnUncertain: true };
const HOST = "https://api.x.com";
const MAX_BODY_BYTES = 256 * 1024;
const NUMERIC_ID = /^\d{1,20}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;

export interface XRawResponse { status: number; headers: { get(name: string): string | null }; /** Null when it was larger than the limit. */ body: string | null }
/** Sends one GET. It throws ProviderNotSentError only when no connection was made; any other failure is unknown. */
export type XTransport = (input: { url: string; accessToken: string }, signal: AbortSignal) => Promise<XRawResponse>;

const NOT_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
/** Whether a fetch failed before a connection existed. With several addresses every attempt must have failed to connect. */
export function notConnected(error: unknown): boolean {
  interface Cause { code?: unknown; syscall?: unknown; errors?: unknown }
  const unconnected = (cause: Cause | null | undefined): boolean => (typeof cause?.code === "string" && NOT_CONNECTED.has(cause.code)) || cause?.syscall === "connect";
  const cause = (error as { cause?: Cause } | null)?.cause;
  return Array.isArray(cause?.errors) && cause.errors.length > 0 ? cause.errors.every((item) => unconnected(item as Cause)) : unconnected(cause);
}

/** Reads at most `limit` bytes of a body and drops the rest. */
export async function readBounded(response: Response, limit = MAX_BODY_BYTES): Promise<string | null> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
}

/** The only code that sends an X read. Errors are replaced, because a native one can quote a header. */
export const liveXTransport: XTransport = async ({ url, accessToken }, signal) => {
  if (new URL(url).origin !== HOST || !/^[\x21-\x7e]{1,4096}$/.test(accessToken)) throw new ProviderNotSentError();
  let response: Response;
  try {
    // A redirect is not followed: it comes back as a 3xx answer and is refused, so the token goes to no other host.
    response = await fetch(url, { method: "GET", headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" }, redirect: "manual", signal });
  } catch (error) {
    if (notConnected(error)) throw new ProviderNotSentError();
    throw new Error("the X request failed");
  }
  try { return { status: response.status, headers: response.headers, body: await readBounded(response) }; }
  catch { throw new Error("the X answer was cut off"); }
};

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Json : null;
const count = (value: string | null): number | null => value !== null && /^\d{1,12}$/.test(value.trim()) ? Number(value) : null;

function metaOf(raw: XRawResponse): ProviderResponseMeta {
  const id = raw.headers.get("x-request-id"), reset = count(raw.headers.get("x-rate-limit-reset"));
  return {
    requestId: id && /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : null,
    limit: count(raw.headers.get("x-rate-limit-limit")), remaining: count(raw.headers.get("x-rate-limit-remaining")),
    resetAt: reset !== null && reset > 0 && reset < 32_503_680_000 ? new Date(reset * 1000).toISOString() : null,
  };
}

const problemType = (value: unknown): string => { const type = object(value)?.type; return typeof type === "string" ? type.split("/").at(-1)! : ""; };
/** The app or plan is refused, not this login: connecting again would not help. */
const APP_REFUSED = new Set(["client-forbidden", "client-not-enrolled", "unsupported-authentication"]);

/** One request, and either the parsed body of a 200 or a classified error. A body is never put in an error. */
async function ask(transport: XTransport, path: string, query: Record<string, string>, accessToken: string, signal: AbortSignal, now: () => Date): Promise<{ body: Json; meta: ProviderResponseMeta; at: Date }> {
  const url = new URL(path, HOST);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  signal.throwIfAborted();
  const raw = await transport({ url: url.toString(), accessToken }, signal);
  const at = now(), meta = metaOf(raw);
  let body: Json | null = null;
  try { body = raw.body === null ? null : object(JSON.parse(raw.body)); } catch { /* handled below */ }
  if (raw.status !== 200) {
    const type = problemType(body);
    if (raw.status === 402 || type === "credits-depleted" || type === "usage-capped") throw new ProviderCallError(402, null, meta);
    if (raw.status === 403 && APP_REFUSED.has(type)) throw new ProviderCallError(422, null, meta);
    if (raw.status === 429) {
      const after = count(raw.headers.get("retry-after"));
      const reset = meta.resetAt ? Math.ceil((Date.parse(meta.resetAt) - at.getTime()) / 1000) : null;
      // The later of the two, between a minute and a day. Without either, the caller's own pause applies.
      const seconds = after === null && reset === null ? null : Math.min(86_400, Math.max(60, after ?? 0, reset ?? 0));
      throw new ProviderCallError(429, seconds, meta);
    }
    // 2xx other than 200 is an answer nobody documented: counted, not repeated.
    if (raw.status > 200 && raw.status < 300) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
    throw new ProviderCallError(raw.status, null, meta);
  }
  if (!body) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
  return { body, meta, at };
}

/** A 200 without data can still carry the reason in `errors`: protected, suspended or gone. */
function withoutData(body: Json, meta: ProviderResponseMeta): never {
  const types = Array.isArray(body.errors) ? body.errors.map(problemType) : [];
  if (types.includes("not-authorized-for-resource")) throw new ProviderAnswerError("PERMISSION", meta);
  if (types.includes("resource-not-found")) throw new ProviderAnswerError("NOT_FOUND", meta);
  throw new ProviderAnswerError("INVALID_RESPONSE", meta);
}

/** Absent is NOT_RETURNED and unreadable is FETCH_ERROR. Neither is ever zero. X's own pages use two names for some counters. */
function counter(name: string, metrics: Json | null, ...fields: string[]): MetricDraft {
  const value = fields.map((field) => metrics?.[field]).find((item) => item !== undefined && item !== null);
  if (value === undefined) return { name, availability: "NOT_RETURNED", quality: "EXACT", value: null };
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return { name, availability: "FETCH_ERROR", quality: "INVALID", value: null };
  return { name, availability: "PRESENT", quality: "EXACT", value: String(value) };
}

const label = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const clean = [...value].filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127).join("").trim();
  return clean ? [...clean].slice(0, Math.floor(max / 2)).join("") : null;
};

interface XProfile { id: string; username: string | null; name: string | null; metrics: MetricDraft[] }
async function readMe(transport: XTransport, accessToken: string, signal: AbortSignal, now: () => Date): Promise<{ profile: XProfile; meta: ProviderResponseMeta; at: Date }> {
  const { body, meta, at } = await ask(transport, "/2/users/me", { "user.fields": "public_metrics" }, accessToken, signal, now);
  const data = object(body.data);
  if (!data) withoutData(body, meta);
  if (typeof data.id !== "string" || !NUMERIC_ID.test(data.id)) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
  const metrics = object(data.public_metrics);
  return {
    meta, at,
    profile: {
      id: data.id, username: typeof data.username === "string" && /^[A-Za-z0-9_]{1,50}$/.test(data.username) ? data.username : null, name: label(data.name, 120),
      metrics: [counter("followers", metrics, "followers_count"), counter("following", metrics, "following_count"), counter("totalPosts", metrics, "tweet_count", "post_count")],
    },
  };
}

interface XPost { id: string; publishedAt: Date | null; kind: "post" | "reply" | "repost"; metrics: MetricDraft[] }
async function readTimeline(transport: XTransport, input: { accessToken: string; userId: string; since: Date | null; cursor: string | null }, signal: AbortSignal, now: () => Date): Promise<{ posts: XPost[]; next: string | null; meta: ProviderResponseMeta; at: Date }> {
  if (!NUMERIC_ID.test(input.userId) || (input.cursor !== null && !CURSOR.test(input.cursor))) throw new ProviderNotSentError();
  const { body, meta, at } = await ask(transport, `/2/users/${input.userId}/tweets`, {
    max_results: String(PAGE_SIZE), exclude: "replies,retweets", "tweet.fields": "created_at,author_id,public_metrics",
    // Older posts are not collected, so X is not asked for them. Whole seconds, as documented.
    ...(input.since ? { start_time: new Date(Math.floor(input.since.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z") } : {}),
    ...(input.cursor ? { pagination_token: input.cursor } : {}),
  }, input.accessToken, signal, now);
  const info = object(body.meta);
  const items = body.data === undefined ? null : body.data;
  if (items === null) {
    // An empty page says so in `meta`. Anything else without data is not an empty account.
    if (info?.result_count !== 0) withoutData(body, meta);
  } else if (!Array.isArray(items) || items.length > PAGE_SIZE) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
  const posts = (items as unknown[] | null ?? []).map((item): XPost => {
    const post = object(item);
    if (!post || typeof post.id !== "string" || !NUMERIC_ID.test(post.id)) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
    // One foreign or unnamed author makes the whole answer unusable; nothing of it is attributed to this account.
    if (post.author_id !== input.userId) throw new ProviderAnswerError(typeof post.author_id === "string" ? "WRONG_ACCOUNT" : "INVALID_RESPONSE", meta);
    const created = typeof post.created_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(post.created_at) ? new Date(post.created_at) : null;
    const references = [post.referenced_tweets, post.referenced_posts].flatMap((list) => Array.isArray(list) ? list : []).map((reference) => object(reference)?.type);
    const metrics = object(post.public_metrics);
    return {
      id: post.id,
      // A time that is missing, unreadable or ahead of this clock leaves the post for a later pass.
      publishedAt: created && !Number.isNaN(created.getTime()) && created <= at ? created : null,
      // Replies and reposts are excluded by the request; these are for an answer that holds one anyway.
      kind: references.some((type) => type === "retweeted" || type === "reposted") ? "repost" : references.includes("replied_to") ? "reply" : "post",
      metrics: [counter("impressions", metrics, "impression_count"), counter("likes", metrics, "like_count"), counter("replies", metrics, "reply_count"), counter("reposts", metrics, "retweet_count", "repost_count")],
    };
  });
  if (new Set(posts.map((post) => post.id)).size !== posts.length) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
  const token = info?.next_token;
  if (token !== undefined && token !== null && (typeof token !== "string" || !CURSOR.test(token) || token === input.cursor)) throw new ProviderAnswerError("INVALID_RESPONSE", meta);
  const reachedCutoff = input.since !== null && posts.some((post) => post.publishedAt !== null && post.publishedAt < input.since!);
  return { posts, next: reachedCutoff ? null : (token as string | null | undefined) ?? null, meta, at };
}

export interface XRuntimeOptions { now?: () => Date; maxPagesPerPass?: number }

export function xRuntime(transport: XTransport, options: XRuntimeOptions = {}): CollectorRuntime {
  const now = options.now ?? (() => new Date());
  const sessionOf = (session: CollectorSession | undefined): CollectorSession => {
    if (!session) throw new ProviderNotSentError();
    return session;
  };
  return {
    adapterVersion: X_ADAPTER_VERSION,
    definition: {
      id: "x-own-reads-v1", platform: "x", adapterVersion: X_ADAPTER_VERSION, capabilityVersion: X_OWN_READS, policyVersion: "observation-manual-stub-v1",
      authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read", "offline.access"] },
      // One page of the newest five posts per pass: the protocol's size. A larger pass is a reviewed change.
      discovery: { supported: true, pageSize: PAGE_SIZE, maxPagesPerPass: options.maxPagesPerPass ?? 1 },
      postMetrics: { supported: true, fields: ["impressions", "likes", "replies", "reposts"], withDiscovery: true },
      accountMetrics: { supported: true, fields: ["followers", "following", "totalPosts"] },
      replies: null,
      limits: { batchSize: PAGE_SIZE, maxPageSize: PAGE_SIZE },
    },
    available: true,
    pricingVersion: X_PRICING_VERSION,
    spending: SPENDING,
    needsSession: true,
    estimateUnits: (purpose) => purpose === "ACCOUNT_METRICS" ? X_USER_UNITS : BigInt(PAGE_SIZE) * X_POST_UNITS,
    discoverPage: async (context, cursor) => {
      const session = sessionOf(context.session);
      const page = await readTimeline(transport, { accessToken: session.accessToken, userId: session.externalAccountId, since: session.since, cursor }, context.signal, now);
      return {
        observedAt: page.at, nextCursor: page.next, reportedUnits: null, meta: page.meta,
        posts: page.posts.map((post) => ({ externalPostId: post.id, publishedAt: post.publishedAt, kind: post.kind, observationKey: `x:post:${post.id}@${page.at.toISOString()}`, metrics: post.metrics })),
      };
    },
    // There is no lookup by post id here: counts come with the account's own list.
    fetchPostMetrics: async () => { throw new ContractError("CAPABILITY_UNAVAILABLE"); },
    fetchAccountMetrics: async (context) => {
      const session = sessionOf(context.session);
      const { profile, meta, at } = await readMe(transport, session.accessToken, context.signal, now);
      if (profile.id !== session.externalAccountId) throw new ProviderAnswerError("WRONG_ACCOUNT", meta);
      return { observedAt: at, observationKey: `x:user:${profile.id}@${at.toISOString()}`, metrics: profile.metrics, reportedUnits: null, meta };
    },
  };
}

const METERING: EvidenceMetering = Object.freeze({
  profileUnits: X_USER_UNITS, postUnits: BigInt(PAGE_SIZE) * X_POST_UNITS, pricingVersion: X_PRICING_VERSION,
  pendingCapability: X_LOGIN_PENDING, grants: X_OWN_READS, spending: SPENDING,
});

/** Who a saved login belongs to, and which of its newest posts it wrote. */
function xIdentity(transport: XTransport): IdentityEvidenceAdapter {
  return ({ accessToken }) => {
    let userId: string | null = null;
    const now = () => new Date();
    return Object.freeze({
      collectorId: "x-own-identity-v1", adapterVersion: X_ADAPTER_VERSION, metering: METERING,
      resolveAuthenticatedProfile: async (signal = AbortSignal.timeout(10_000)) => {
        const { profile } = await readMe(transport, accessToken, signal, now);
        userId = profile.id;
        return { platform: "x", identityNamespace: "x", externalAccountId: profile.id, entityType: "profile", displayHandle: profile.username, displayName: profile.name };
      },
      lookupPostAuthors: async (ids: string[], signal = AbortSignal.timeout(10_000)) => {
        if (!userId) throw new ProviderNotSentError();
        const { posts } = await readTimeline(transport, { accessToken, userId, since: null, cursor: null }, signal, now);
        return posts.filter((post) => ids.includes(post.id)).map((post) => ({ externalPostId: post.id, authorExternalAccountId: userId! }));
      },
    });
  };
}

/** The identity check production code uses, or null while the operator has not opted in. It takes no transport. */
export function productionXIdentity(config: { xLiveReads?: boolean }): IdentityEvidenceAdapter | null {
  return config.xLiveReads === true ? xIdentity(liveXTransport) : null;
}

export function fixtureXIdentity(transport: XTransport): IdentityEvidenceAdapter {
  if (process.env.NODE_ENV === "production") throw new Error("fixture identity checks are not allowed in production");
  return xIdentity(transport);
}
