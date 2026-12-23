export const API_PREFIX = "/api/v1" as const;

export const PRODUCT_NAME = "irl" as const;

export type ScopeKind = "PERSONAL" | "WORKSPACE";

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER";

export type ServiceName = "web" | "api" | "worker";

export const WORKSPACE_SETTING_FIELDS = ["manualCooldown", "collectionEnabled"] as const;

export type WorkspaceSettingField = (typeof WORKSPACE_SETTING_FIELDS)[number];

export interface WorkspaceSettings {
  scopeId: string;
  manualCooldown: string;
  collectionEnabled: boolean;
}

export {
  API_ERROR_CODES,
  ContractError,
  SchemaError,
  apiErrorBody,
  type ApiErrorBody,
  type ApiErrorCode,
  type ErrorDetails,
} from "./errors.js";
export { parseExternalId, parseScopeId } from "./identifiers.js";
export {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  decodeCursor,
  encodeCursor,
  parsePageRequest,
  type Page,
  type PageCursor,
  type PageRequest,
} from "./pagination.js";
export {
  AVAILABILITY,
  QUALITY,
  parseMetricValue,
  parseVersionEnvelope,
  type Availability,
  type MetricValue,
  type Quality,
  type VersionEnvelope,
} from "./metrics.js";
export * from "./post-metrics.js";
