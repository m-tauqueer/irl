import { parseScopeId, type ScopeKind, type WorkspaceRole } from "@ca/contracts";
export { FIXTURE_COLLECTORS, collectorById, isFullyCapable, missingCapabilities, registerCollector, type CollectorDefinition } from "./collectors.js";
export { assertObservationTime, assertSourceAttribution, metricColumns, normalizeMetric, type MetricDraft, type NormalizedMetric } from "./observations.js";
export { classifyProviderFailure, type ClassifiedFailure, type ProviderFailureKind } from "./failures.js";

export interface ScopeRef {
  scopeId: string;
  kind: ScopeKind;
}

export interface ActorContext {
  userId: string;
  scope: ScopeRef;
  role: WorkspaceRole | "PERSONAL_OWNER";
}

export function requiresExplicitScope(scopeId: string | undefined): string {
  return parseScopeId(scopeId);
}
