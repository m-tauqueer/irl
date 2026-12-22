export const API_ERROR_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN_SCOPE",
  "INSUFFICIENT_ROLE",
  "ACCOUNT_OWNERSHIP_CONFLICT",
  "REAUTH_REQUIRED",
  "CAPABILITY_UNAVAILABLE",
  "COOLDOWN_ACTIVE",
  "BUDGET_EXHAUSTED",
  "PROVIDER_RATE_LIMITED",
  "BASELINE_INSUFFICIENT",
  "OUTBOUND_PAUSED",
  "AI_BUSY",
  "AI_POLICY_BLOCKED",
  "AI_NO_EVIDENCE",
  "IMPORT_INVALID",
  "INVITE_INVALID",
  "VALIDATION_ERROR",
  "NOT_FOUND",
  "CONFLICT",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

const API_ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  UNAUTHENTICATED: "Authentication is required.",
  FORBIDDEN_SCOPE: "That scope is not available.",
  INSUFFICIENT_ROLE: "This action is not available for the current role.",
  ACCOUNT_OWNERSHIP_CONFLICT: "That social profile cannot be connected.",
  REAUTH_REQUIRED: "The connection needs to be authorized again.",
  CAPABILITY_UNAVAILABLE: "That provider capability is not available.",
  COOLDOWN_ACTIVE: "This action is in a cooldown period.",
  BUDGET_EXHAUSTED: "The usage allowance is exhausted.",
  PROVIDER_RATE_LIMITED: "The provider rate limit was reached.",
  BASELINE_INSUFFICIENT: "There is not enough history for this comparison.",
  OUTBOUND_PAUSED: "The operator has paused calls to outside services.",
  AI_BUSY: "Another report is being written. Try again shortly.",
  AI_POLICY_BLOCKED: "This account holds data that may not be sent to a model.",
  AI_NO_EVIDENCE: "There is no measured value to explain yet.",
  IMPORT_INVALID: "The import could not be accepted.",
  INVITE_INVALID: "This invitation is no longer available.",
  VALIDATION_ERROR: "The request could not be accepted.",
  NOT_FOUND: "The record was not found.",
  CONFLICT: "This action conflicts with the current state.",
  INTERNAL_ERROR: "The request could not be completed.",
  SERVICE_UNAVAILABLE: "The service is unavailable. Try again.",
};

export class SchemaError extends Error {
  constructor() {
    super("The value could not be accepted.");
    this.name = "SchemaError";
  }
}

/** Why, in a form a screen can act on. It reaches the caller, so it holds only what that caller may already read. */
export interface ErrorDetails { reason: string; [name: string]: unknown }

export class ContractError extends Error {
  readonly code: ApiErrorCode;
  readonly details: ErrorDetails | null;

  constructor(code: ApiErrorCode, details: ErrorDetails | null = null) {
    super(API_ERROR_MESSAGES[code]);
    this.name = "ContractError";
    this.code = code;
    this.details = details;
  }
}

export interface ApiErrorBody {
  code: ApiErrorCode;
  message: string;
}

export function apiErrorBody(code: ApiErrorCode): ApiErrorBody {
  return { code, message: API_ERROR_MESSAGES[code] };
}
