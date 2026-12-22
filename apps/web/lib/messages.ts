/** Plain copy for the API error codes a form can receive. Unknown codes never show internals. */
const MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "Your session has ended. Sign in again.",
  FORBIDDEN_SCOPE: "This workspace is not available to you.",
  INSUFFICIENT_ROLE: "Your role does not allow this action. Ask an owner or admin.",
  INVITE_INVALID: "This invitation has expired or is no longer available.",
  CONFLICT: "This conflicts with the current state. Reload the page and try again.",
  VALIDATION_ERROR: "Check the values and try again.",
  CAPABILITY_UNAVAILABLE: "This is not available for this account or installation. Nothing was requested or counted.",
  BUDGET_EXHAUSTED: "The usage allowance is used up. Nothing was requested from the provider.",
  COOLDOWN_ACTIVE: "This was refreshed recently. Try again after the cooldown.",
  PROVIDER_RATE_LIMITED: "The provider asked us to wait. Collection resumes after the hold ends.",
  OUTBOUND_PAUSED: "The operator has paused calls to outside services. Nothing was requested or counted.",
  REAUTH_REQUIRED: "The connection must be authorized again before it can collect.",
  ACCOUNT_OWNERSHIP_CONFLICT: "That social profile cannot be connected here.",
  SERVICE_UNAVAILABLE: "The service did not answer. Wait a moment, then try again.",
  NOT_FOUND: "That record is not in this workspace.",
};
export function errorMessage(code: string | undefined): string {
  return MESSAGES[code ?? ""] ?? "The action could not be completed. Try again.";
}
