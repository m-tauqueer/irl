export type ProviderFailureKind = "THROTTLE" | "TRANSIENT" | "PERMISSION" | "DELETION" | "UNSUPPORTED" | "PAYMENT_REQUIRED";

export interface ClassifiedFailure {
  kind: ProviderFailureKind;
  retryAfterMs: number | null;
  storeSnapshot: false;
  connectionStatus: "ACTIVE" | "REAUTH_REQUIRED" | null;
  deletionState: "ACTIVE" | "DELETED" | null;
}

export function classifyProviderFailure(input: { status: number; retryAfterSeconds?: number | null }): ClassifiedFailure {
  if (input.status === 429) {
    const seconds = input.retryAfterSeconds;
    return { kind: "THROTTLE", retryAfterMs: seconds !== undefined && seconds !== null && seconds >= 0 ? Math.round(seconds * 1000) : null, storeSnapshot: false, connectionStatus: null, deletionState: null };
  }
  if (input.status === 401 || input.status === 403) {
    return { kind: "PERMISSION", retryAfterMs: null, storeSnapshot: false, connectionStatus: "REAUTH_REQUIRED", deletionState: null };
  }
  if (input.status === 404) {
    return { kind: "DELETION", retryAfterMs: null, storeSnapshot: false, connectionStatus: null, deletionState: "DELETED" };
  }
  // Credit is used up or payment is asked for. Nothing is retried, and the allowance is stopped (settleProviderFailure).
  if (input.status === 402) {
    return { kind: "PAYMENT_REQUIRED", retryAfterMs: null, storeSnapshot: false, connectionStatus: null, deletionState: null };
  }
  // Any other refusal of the request itself, a redirect included: asking again would get the same answer.
  if (input.status >= 300 && input.status <= 499 && input.status !== 408) {
    return { kind: "UNSUPPORTED", retryAfterMs: null, storeSnapshot: false, connectionStatus: null, deletionState: null };
  }
  if (input.status >= 500 && input.status <= 599) {
    return { kind: "TRANSIENT", retryAfterMs: null, storeSnapshot: false, connectionStatus: null, deletionState: null };
  }
  return { kind: "TRANSIENT", retryAfterMs: null, storeSnapshot: false, connectionStatus: null, deletionState: null };
}
