import { ContractError } from "@ca/contracts";
import type { MetricDraft } from "./observations.js";
import { liveXTransport, xRuntime, type XRuntimeOptions, type XTransport } from "./x-read.js";

export interface CollectorDefinition {
  id: string;
  platform: "x" | "linkedin" | "instagram" | "reddit";
  adapterVersion: string;
  capabilityVersion: string;
  policyVersion: string;
  authorization: { grant: "oauth_pkce"; permissions: string[] };
  /** `maxPagesPerPass` ends a pass early on purpose, to bound what one pass can cost. */
  discovery: { supported: boolean; pageSize: number; maxPagesPerPass?: number } | null;
  /** `withDiscovery`: the provider's post list already carries the counts, so there is no separate counts request. */
  postMetrics: { supported: boolean; fields: string[]; withDiscovery?: boolean };
  accountMetrics: { supported: boolean; fields: string[] };
  replies: { supported: boolean } | null;
  limits: { batchSize: number; maxPageSize: number };
}

const registry = new Map<string, CollectorDefinition>();

export function registerCollector(definition: CollectorDefinition): void {
  if (registry.has(definition.id)) return;
  registry.set(definition.id, definition);
}

export function collectorById(id: string): CollectorDefinition | undefined {
  return registry.get(id);
}

export function isFullyCapable(definition: CollectorDefinition): boolean {
  return definition.discovery?.supported === true
    && definition.postMetrics.supported
    && definition.postMetrics.fields.includes("impressions")
    && definition.accountMetrics.supported
    && definition.accountMetrics.fields.includes("followers");
}

export function missingCapabilities(definition: CollectorDefinition): string[] {
  const missing: string[] = [];
  if (!definition.discovery?.supported) missing.push("discovery");
  if (!definition.postMetrics.fields.includes("impressions")) missing.push("impressions");
  if (!definition.accountMetrics.fields.includes("followers")) missing.push("followers");
  if (!definition.replies?.supported) missing.push("replies");
  return missing;
}

export const FIXTURE_COLLECTORS: CollectorDefinition[] = [
  {
    id: "fixture-no-impressions",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-no-impressions",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read"] },
    discovery: { supported: true, pageSize: 100 },
    postMetrics: { supported: true, fields: ["likes", "replies", "reposts"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: null,
    limits: { batchSize: 100, maxPageSize: 100 },
  },
  {
    id: "fixture-no-discovery",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-no-discovery",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read"] },
    discovery: null,
    postMetrics: { supported: true, fields: ["impressions", "likes"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: { supported: false },
    limits: { batchSize: 100, maxPageSize: 100 },
  },
  {
    id: "fixture-read-complete",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-read-complete",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read"] },
    discovery: { supported: true, pageSize: 100 },
    postMetrics: { supported: true, fields: ["impressions", "likes", "replies", "reposts"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: { supported: true },
    limits: { batchSize: 100, maxPageSize: 100 },
  },
];

for (const collector of FIXTURE_COLLECTORS) registerCollector(collector);

// Provider-verified identity evidence for a stub-to-official upgrade.
// A live adapter answers from an authenticated provider session; fixtures answer from declared data.
export interface ProviderProfileEvidence {
  platform: string;
  identityNamespace: string;
  externalAccountId: string;
  entityType: string;
  displayHandle?: string | null;
  displayName?: string | null;
}

export interface ProviderPostAuthorship {
  externalPostId: string;
  authorExternalAccountId: string;
}

export interface IdentityEvidenceCollector {
  collectorId: string;
  adapterVersion: string;
  resolveAuthenticatedProfile(signal?: AbortSignal): Promise<ProviderProfileEvidence>;
  lookupPostAuthors(externalPostIds: string[], signal?: AbortSignal): Promise<ProviderPostAuthorship[]>;
  /** Set on every collector that really asks a provider: each of its requests is admitted and counted first. */
  readonly metering?: EvidenceMetering;
}

export interface EvidenceMetering {
  profileUnits: bigint;
  postUnits: bigint;
  pricingVersion: string;
  /** Capability of a saved login that has not been checked yet. */
  pendingCapability: string;
  /** Capability the login gets once its profile is verified. */
  grants: string;
  spending: SpendingRule;
}

/** Limits that live in the code, below whatever the operator recorded. */
export interface SpendingRule {
  /** Only a free grant with an expiry, and with automatic recharge seen switched off, may pay. */
  freeGrantOnly: true;
  /** The installation-wide unit limit is never read as more than this. */
  maxInstallationUnits: bigint;
  /** A call whose answer was lost blocks every further call until the operator has counted it. */
  stopOnUncertain: true;
}

// The server builds a collector from the stub's own stored provider login; callers never supply evidence directly.
export type IdentityEvidenceAdapter = (session: { accessToken: string }) => IdentityEvidenceCollector;

// Fixture collectors are recognised by object identity, not by name, so renaming cannot bypass the production refusal.
const FIXTURE_EVIDENCE = new WeakSet<IdentityEvidenceCollector>();

export function isFixtureEvidence(collector: IdentityEvidenceCollector): boolean {
  return FIXTURE_EVIDENCE.has(collector);
}

export function fixtureIdentityEvidence(input: { profile: ProviderProfileEvidence; posts: ProviderPostAuthorship[] }): IdentityEvidenceCollector {
  const collector: IdentityEvidenceCollector = {
    collectorId: "fixture-identity-evidence",
    adapterVersion: "fixture-1",
    resolveAuthenticatedProfile: async () => ({ ...input.profile }),
    lookupPostAuthors: async (externalPostIds) => input.posts.filter((post) => externalPostIds.includes(post.externalPostId)).map((post) => ({ ...post })),
  };
  FIXTURE_EVIDENCE.add(collector);
  return collector;
}

// A declared post is verified only when the provider returned it with the authenticated profile as author.
// A post the provider did not return is not verified.
export function verifyDeclaredAuthorship(
  profile: Pick<ProviderProfileEvidence, "externalAccountId">,
  declaredExternalPostIds: string[],
  returned: ProviderPostAuthorship[],
): { verified: string[]; rejected: string[] } {
  const authors = new Map<string, Set<string>>();
  for (const post of returned) {
    const set = authors.get(post.externalPostId) ?? new Set<string>();
    set.add(post.authorExternalAccountId);
    authors.set(post.externalPostId, set);
  }
  const verified: string[] = [];
  const rejected: string[] = [];
  for (const id of declaredExternalPostIds) {
    const set = authors.get(id);
    if (set && set.size === 1 && set.has(profile.externalAccountId)) verified.push(id);
    else rejected.push(id);
  }
  return { verified, rejected };
}

// ---------------------------------------------------------------------------------------------
// Executable collectors (P04.S03). A runtime does the outbound work for one adapter version.
// The worker resolves a runtime from a registry by the binding's adapter version; callers never
// name a collector. Production wiring only knows the live X runtime, which refuses until the
// real X gate (P00.S02.T02) passes. Fixture runtimes exist for tests and cannot enter a production
// registry.
// ---------------------------------------------------------------------------------------------

export type CollectionPurpose = "DISCOVERY" | "POST_METRICS" | "ACCOUNT_METRICS";

export const COLLECTION_PURPOSES: readonly CollectionPurpose[] = ["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS"];

/** Server-created; holds scoped identifiers only. Never client- or model-supplied. */
export interface CollectorContext {
  scopeId: string;
  accountId: string;
  bindingId: string;
  signal: AbortSignal;
  /** Only for a runtime with `needsSession`: the account's own opened login, loaded by the worker. */
  session?: CollectorSession;
}

export interface CollectorSession {
  accessToken: string;
  /** The verified profile this account owns. A provider answer about anyone else is refused. */
  externalAccountId: string;
  /** Posts from before this moment are not collected. */
  since: Date;
}

/** What a response said about itself. Never a body, a header value beyond these, or a token. */
export interface ProviderResponseMeta { requestId: string | null; limit: number | null; remaining: number | null; resetAt: string | null }

export interface CollectedPostMetrics {
  externalPostId: string;
  /** Provider-scoped identity of this observation; replays with the same key never duplicate a snapshot. */
  observationKey: string;
  metrics: MetricDraft[];
}

export interface CollectedPostFailure {
  externalPostId: string;
  error: "NOT_FOUND" | "FETCH_ERROR";
}

export interface PostMetricsResponse {
  observedAt: Date;
  posts: Array<CollectedPostMetrics | CollectedPostFailure>;
  /** Usage the provider reported for this call, when it reports any. Null means estimate only. */
  reportedUnits: bigint | null;
  meta?: ProviderResponseMeta;
}

export interface AccountMetricsResponse {
  observedAt: Date;
  observationKey: string;
  metrics: MetricDraft[];
  reportedUnits: bigint | null;
  meta?: ProviderResponseMeta;
}

export interface DiscoveryPageResponse {
  observedAt: Date;
  posts: Array<{ externalPostId: string; publishedAt: Date | null; kind: "post" | "reply" | "repost"; observationKey: string; metrics: MetricDraft[] }>;
  /** Null when the provider list is exhausted for this pass. */
  nextCursor: string | null;
  reportedUnits: bigint | null;
  meta?: ProviderResponseMeta;
}

/** A provider HTTP failure. The status is classified by classifyProviderFailure. */
export class ProviderCallError extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | null;
  readonly meta: ProviderResponseMeta | null;

  constructor(status: number, retryAfterSeconds: number | null = null, meta: ProviderResponseMeta | null = null) {
    super("provider call failed");
    this.name = "ProviderCallError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.meta = meta;
  }
}

/** The request never left this machine: no connection was made. */
export class ProviderNotSentError extends Error {
  constructor() {
    super("provider call was not sent");
    this.name = "ProviderNotSentError";
  }
}

/** The provider answered with success, so the call counts in full, but the answer cannot be used. */
export class ProviderAnswerError extends Error {
  readonly reason: "INVALID_RESPONSE" | "WRONG_ACCOUNT" | "PERMISSION" | "NOT_FOUND";
  readonly meta: ProviderResponseMeta | null;

  constructor(reason: ProviderAnswerError["reason"], meta: ProviderResponseMeta | null = null) {
    super("provider answer cannot be used");
    this.name = "ProviderAnswerError";
    this.reason = reason;
    this.meta = meta;
  }
}

export interface CollectorRuntime {
  readonly adapterVersion: string;
  readonly definition: CollectorDefinition;
  /** False until real authorized evidence exists for this adapter. */
  readonly available: boolean;
  readonly pricingVersion: string;
  /** Limits in the code for a runtime that can spend. */
  readonly spending?: SpendingRule;
  /** The worker must open the account's saved login for each call. */
  readonly needsSession?: boolean;
  /** Conservative units for one call that touches `resources` provider resources. */
  estimateUnits(purpose: CollectionPurpose, resources: number): bigint;
  discoverPage(context: CollectorContext, cursor: string | null): Promise<DiscoveryPageResponse>;
  fetchPostMetrics(context: CollectorContext, request: { externalPostIds: string[]; fields: string[] }): Promise<PostMetricsResponse>;
  fetchAccountMetrics(context: CollectorContext): Promise<AccountMetricsResponse>;
}

export interface CollectorRegistry {
  resolve(adapterVersion: string): CollectorRuntime | undefined;
}

function refuse(): never {
  throw new ContractError("CAPABILITY_UNAVAILABLE");
}

/** Live X while the operator has not opted in (decision 0023): it refuses every call. It has no publishing method. */
const LIVE_X_RUNTIME: CollectorRuntime = {
  adapterVersion: "x-oauth-pkce-v1",
  definition: {
    id: "x-read-v1",
    platform: "x",
    adapterVersion: "x-oauth-pkce-v1",
    capabilityVersion: "x-login-pending-v1",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read"] },
    discovery: null,
    postMetrics: { supported: false, fields: [] },
    accountMetrics: { supported: false, fields: [] },
    replies: null,
    limits: { batchSize: 100, maxPageSize: 100 },
  },
  available: false,
  pricingVersion: "unverified",
  estimateUnits: () => refuse(),
  discoverPage: async () => refuse(),
  fetchPostMetrics: async () => refuse(),
  fetchAccountMetrics: async () => refuse(),
};
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
export const LIVE_X_COLLECTOR: CollectorRuntime = deepFreeze(LIVE_X_RUNTIME);
/**
 * The live Instagram professional-account runtime (decision 0022). It refuses every call until the real
 * account, app and scope gates pass (P10.S01.T01), requests no permission, and has no messaging or publishing method.
 */
const LIVE_INSTAGRAM_RUNTIME: CollectorRuntime = {
  adapterVersion: "instagram-professional-v1",
  definition: {
    id: "instagram-read-v1",
    platform: "instagram",
    adapterVersion: "instagram-professional-v1",
    capabilityVersion: "instagram-login-pending-v1",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: [] },
    discovery: null,
    postMetrics: { supported: false, fields: [] },
    accountMetrics: { supported: false, fields: [] },
    replies: null,
    limits: { batchSize: 1, maxPageSize: 1 },
  },
  available: false,
  pricingVersion: "unverified",
  estimateUnits: () => refuse(),
  discoverPage: async () => refuse(),
  fetchPostMetrics: async () => refuse(),
  fetchAccountMetrics: async () => refuse(),
};
export const LIVE_INSTAGRAM_COLLECTOR: CollectorRuntime = deepFreeze(LIVE_INSTAGRAM_RUNTIME);

/** The runtime that really reads X. Built once, with no transport to pass in; reachable only through the opt-in below. */
const OPTED_IN_X_COLLECTOR: CollectorRuntime = deepFreeze(xRuntime(liveXTransport));

/** The reviewed live runtimes. A registry without fixtures accepts only these objects. */
const LIVE_RUNTIMES = new WeakSet<CollectorRuntime>([LIVE_X_COLLECTOR, OPTED_IN_X_COLLECTOR, LIVE_INSTAGRAM_COLLECTOR]);

const FIXTURE_RUNTIMES = new WeakSet<CollectorRuntime>();

export function isFixtureRuntime(runtime: CollectorRuntime): boolean {
  return FIXTURE_RUNTIMES.has(runtime);
}

/** A test collector. It is recognised by object identity, so renaming it cannot pass a production registry. */
export function fixtureCollectorRuntime(input: {
  adapterVersion: string;
  definition: CollectorDefinition;
  pricingVersion?: string;
  unitsPerResource?: bigint;
  discoverPage?: CollectorRuntime["discoverPage"];
  fetchPostMetrics?: CollectorRuntime["fetchPostMetrics"];
  fetchAccountMetrics?: CollectorRuntime["fetchAccountMetrics"];
}): CollectorRuntime {
  const perResource = input.unitsPerResource ?? 1n;
  const runtime: CollectorRuntime = {
    adapterVersion: input.adapterVersion,
    definition: input.definition,
    available: true,
    pricingVersion: input.pricingVersion ?? "fixture-pricing-1",
    estimateUnits: (_purpose, resources) => perResource * BigInt(Math.max(1, resources)),
    discoverPage: input.discoverPage ?? (async () => refuse()),
    fetchPostMetrics: input.fetchPostMetrics ?? (async () => refuse()),
    fetchAccountMetrics: input.fetchAccountMetrics ?? (async () => refuse()),
  };
  FIXTURE_RUNTIMES.add(runtime);
  return runtime;
}

/** The real X runtime with a test transport and clock. Kept out of production like every fixture. */
export function fixtureXCollector(transport: XTransport, options: XRuntimeOptions = {}): CollectorRuntime {
  if (process.env.NODE_ENV === "production") throw new Error("fixture collectors are not allowed in production");
  const runtime = xRuntime(transport, options);
  FIXTURE_RUNTIMES.add(runtime);
  return runtime;
}

export function createCollectorRegistry(runtimes: CollectorRuntime[], options: { allowFixtures: boolean; nodeEnv?: string }): CollectorRegistry {
  const byAdapter = new Map<string, CollectorRuntime>();
  for (const runtime of runtimes) {
    if (FIXTURE_RUNTIMES.has(runtime) && (!options.allowFixtures || options.nodeEnv === "production")) {
      throw new Error("fixture collectors are not allowed in this registry");
    }
    // Copies or hand-built objects are neither reviewed live runtimes nor fixtures.
    if (!FIXTURE_RUNTIMES.has(runtime) && !LIVE_RUNTIMES.has(runtime)) throw new Error("unknown collector runtime");
    if (byAdapter.has(runtime.adapterVersion)) throw new Error("duplicate collector adapter");
    byAdapter.set(runtime.adapterVersion, runtime);
  }
  return { resolve: (adapterVersion) => byAdapter.get(adapterVersion) };
}

/** The only registry production code builds. It cannot hold a fixture collector. X is read only after X_LIVE_READS=true. */
export function productionCollectorRegistry(config: { xLiveReads?: boolean } = {}): CollectorRegistry {
  return createCollectorRegistry([config.xLiveReads === true ? OPTED_IN_X_COLLECTOR : LIVE_X_COLLECTOR, LIVE_INSTAGRAM_COLLECTOR], { allowFixtures: false, nodeEnv: "production" });
}

export function supportsPurpose(definition: CollectorDefinition, purpose: CollectionPurpose): boolean {
  if (purpose === "DISCOVERY") return definition.discovery?.supported === true;
  if (purpose === "POST_METRICS") return definition.postMetrics.supported && !definition.postMetrics.withDiscovery;
  return definition.accountMetrics.supported;
}

/** The job that brings post counts from this source. */
export function postCountsPurpose(definition: CollectorDefinition): CollectionPurpose {
  return definition.postMetrics.withDiscovery ? "DISCOVERY" : "POST_METRICS";
}

/** The runtime for a binding and purpose, or CAPABILITY_UNAVAILABLE. Never substitutes another collector. */
export function runtimeFor(registry: CollectorRegistry, adapterVersion: string, purpose: CollectionPurpose): CollectorRuntime {
  const runtime = registry.resolve(adapterVersion);
  if (!runtime || !runtime.available || !supportsPurpose(runtime.definition, purpose)) throw new ContractError("CAPABILITY_UNAVAILABLE");
  return runtime;
}

/**
 * X documents a 30-day creation-age limit for non-public, organic and promoted metrics. Public counters
 * keep being requested after that; expired private fields are recorded as WINDOW_EXPIRED, never as zero.
 */
export const PRIVATE_POST_FIELDS: readonly string[] = ["impressions"];
export const PRIVATE_FIELD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function postFieldsForAge(definition: CollectorDefinition, input: { publishedAt: Date | null; now: Date }): { request: string[]; windowExpired: string[] } {
  const fields = definition.postMetrics.fields;
  const age = input.publishedAt ? input.now.getTime() - input.publishedAt.getTime() : Number.POSITIVE_INFINITY;
  const expired = age > PRIVATE_FIELD_MAX_AGE_MS;
  return {
    request: fields.filter((field) => !(expired && PRIVATE_POST_FIELDS.includes(field))),
    windowExpired: expired ? fields.filter((field) => PRIVATE_POST_FIELDS.includes(field)) : [],
  };
}
