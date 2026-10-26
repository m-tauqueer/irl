import { parseScopeId, type ScopeKind, type WorkspaceRole } from "@ca/contracts";
export {
  COLLECTION_PURPOSES,
  FIXTURE_COLLECTORS,
  LIVE_X_COLLECTOR,
  PRIVATE_FIELD_MAX_AGE_MS,
  PRIVATE_POST_FIELDS,
  ProviderCallError,
  collectorById,
  createCollectorRegistry,
  fixtureCollectorRuntime,
  isFixtureRuntime,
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
export { assertObservationTime, assertSourceAttribution, metricColumns, normalizeMetric, type MetricDraft, type NormalizedMetric } from "./observations.js";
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

export {
  REPORT_DEADLINE_MS,
  REPORT_OUTPUT_TOKENS,
  REPORT_POLICY_VERSION,
  REPORT_PROMPT_VERSION,
  REPORT_SCHEMA_VERSION,
  activeAdapter,
  authorizationHeaders,
  buildBundle,
  decodeProviderResult,
  permitEvidence,
  prepareReportRequest,
  reportCacheKey,
  reportPrompt,
  reportSchema,
  validateReport,
  type BundleResult,
  type EvidenceFact,
  type EvidenceInput,
  type PreparedReportRequest,
  type ProviderRaw,
  type ReportBundle,
  type ReportDocument,
  type ReportValidation,
} from "./reports.js";

export function requiresExplicitScope(scopeId: string | undefined): string {
  return parseScopeId(scopeId);
}
