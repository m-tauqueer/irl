import { parseScopeId, type ScopeKind, type WorkspaceRole } from "@ca/contracts";
export {
  COLLECTION_PURPOSES,
  FIXTURE_COLLECTORS,
  LIVE_INSTAGRAM_COLLECTOR,
  LIVE_X_COLLECTOR,
  PRIVATE_FIELD_MAX_AGE_MS,
  PRIVATE_POST_FIELDS,
  ProviderAnswerError,
  ProviderCallError,
  ProviderNotSentError,
  collectorById,
  createCollectorRegistry,
  fixtureCollectorRuntime,
  fixtureXCollector,
  isFixtureRuntime,
  postCountsPurpose,
  postFieldsForAge,
  productionCollectorRegistry,
  runtimeFor,
  supportsPurpose,
  type AccountMetricsResponse,
  type CollectedPostFailure,
  type CollectedPostMetrics,
  type CollectionPurpose,
  type CollectorContext,
  type CollectorRegistry,
  type CollectorRuntime,
  type CollectorSession,
  type EvidenceMetering,
  type ProviderResponseMeta,
  type SpendingRule,
  type DiscoveryPageResponse,
  type PostMetricsResponse,
  fixtureIdentityEvidence,
  isFixtureEvidence,
  isFullyCapable,
  missingCapabilities,
  registerCollector,
  verifyDeclaredAuthorship,
  type CollectorDefinition,
  type IdentityEvidenceAdapter,
  type IdentityEvidenceCollector,
  type ProviderPostAuthorship,
  type ProviderProfileEvidence,
} from "./collectors.js";
export {
  X_ADAPTER_VERSION,
  X_LOGIN_PENDING,
  X_MAX_UNITS,
  X_OWN_READS,
  X_POST_UNITS,
  X_PRICING_VERSION,
  X_PROTOCOL_UNITS,
  X_USER_UNITS,
  fixtureXIdentity,
  notConnected,
  productionXIdentity,
  readBounded,
  type XTransport,
  type XRawResponse,
} from "./x-read.js";
export { CLOCK_SKEW_MS, assertObservationTime, assertSourceAttribution, metricColumns, normalizeMetric, type MetricDraft, type NormalizedMetric } from "./observations.js";
export { classifyProviderFailure, type ClassifiedFailure, type ProviderFailureKind } from "./failures.js";
export { DEFAULT_POLLING_POLICY, X_READ_ADAPTER, discoverEligiblePage, duePosts, planPoll, postCadenceMs, purposeCadenceMs, type DiscoveredPost, type PollingPolicy } from "./discovery.js";
export {
  ANALYTICS_ALGORITHM,
  ANALYTICS_FORMULAS,
  ANALYTICS_SCHEMA,
  acceleration,
  ageToleranceMs,
  COHORT_DEFAULTS,
  COHORT_LIMIT,
  COHORT_LOOKBACK,
  MIN_COHORT,
  COHORT_VERSION,
  compareCountWithCohort,
  compareWithCohort,
  coreEngagement,
  engagementRate,
  followerChange,
  netVelocity,
  portfolioSum,
  postFacts,
  roundFact,
  selectSameAgeCohort,
  selectSameAgeVelocityCohort,
  sourceSegment,
  visiblePoints,
  type CohortExclusion,
  type CohortPost,
  type CohortReference,
  type CohortStatus,
  type CountComparison,
  type CountPoint,
  type SameAgeCohort,
  type FactStatus,
  type RateFact,
} from "./analytics.js";

export interface ScopeRef {
  scopeId: string;
  kind: ScopeKind;
}

export interface ActorContext {
  userId: string;
  scope: ScopeRef;
  role: WorkspaceRole | "PERSONAL_OWNER";
}

export * from "./comparable-ages.js";
export * from "./entry.js";
export * from "./linkedin.js";
export * from "./report-evidence.js";
export * from "./report-grammar.js";
export * from "./report-reasons.js";
export * from "./report-sentences.js";
export * from "./reports.js";
export * from "./report-runtime.js";

export function requiresExplicitScope(scopeId: string | undefined): string {
  return parseScopeId(scopeId);
}
export * from "./instagram.js";
