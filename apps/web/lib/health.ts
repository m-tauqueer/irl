import { linkedInAddress } from "./linkedin.ts";

export interface AccountHealth {
  accountId: string; platform: string; displayHandle: string | null; displayName: string | null; identityStatus: string; connectionStatus: string;
  credentialHealth: string; capabilityVersion: string | null; /** A login is saved and not yet checked. */ loginPending: boolean; lastCollectedAt: string | null; lastManualEntryAt: string | null;
}
export interface PurposeHealth { purpose: string; lastAttemptAt: string | null; lastSuccessAt: string | null; lastOutcome: string | null; lastFailureReason: string | null; nextRunAt: string | null; lastPlanOutcome: string | null; inFlight: boolean }
export interface CollectionStatus {
  accounts: Array<{ accountId: string; heldUntil: string | null; lastPostObservationAt: string | null; lastFollowerObservationAt: string | null; source: { state: "NOT_CONNECTED" | "DISABLED" | "AVAILABLE"; provides: string[]; missing: string[]; /** The job that brings post counts here. */ postCountsWith?: string }; purposes: PurposeHealth[] }>;
  usage: { pendingUnits: string; uncertainUnits: string; confirmedEstimatedUnits: string; providerReportedUnits: string; confirmedWithoutProviderReport: number };
  allowance: Record<string, string>;
  connectable: Record<string, boolean>;
  /** Whether this installation may ask the platform whose login was saved. */
  checkable: Record<string, boolean>;
  /** The operator holds every call to outside services, for example after a restore. */
  outboundHeld?: boolean;
}
export type AccountStatus = CollectionStatus["accounts"][number];
export interface Health { tone: "neutral" | "good" | "warn" | "bad"; label: string; detail: string; /** The reader should act or wait; shown on Overview. */ attention: boolean; stale: boolean; /** A refresh now would be refused before anything is asked of the provider. */ refreshable: boolean }

export const PURPOSE_LABEL: Record<string, string> = { DISCOVERY: "New posts", POST_METRICS: "Post counts", ACCOUNT_METRICS: "Followers" };
const FAILURE: Record<string, string> = {
  THROTTLE: "the provider limited requests", PROVIDER_RATE_LIMITED: "the provider limited requests", PERMISSION: "the provider refused the connection", REAUTH_REQUIRED: "the provider refused the connection",
  TRANSIENT: "a temporary provider error", TIMEOUT: "the provider did not answer in time", INVALID_RESPONSE: "the provider's answer could not be read", UNSUPPORTED: "the provider does not support this read",
  BUDGET_EXHAUSTED: "the usage allowance is used up", CAPABILITY_UNAVAILABLE: "the source is turned off",
  PAYMENT_REQUIRED: "the provider asked for payment, so its use was stopped", USAGE_UNCERTAIN: "an earlier answer was lost, and the operator must count that call first",
  WRONG_ACCOUNT: "the saved login belongs to another profile", NOT_FOUND: "the provider did not find the profile", NOT_SENT: "no connection to the provider could be made", SERVICE_UNAVAILABLE: "the login could not be renewed yet",
  OUTBOUND_PAUSED: "the operator paused outside calls", RESTORED: "the installation was restored from a backup while it ran",
};
export const failureText = (reason: string | null): string => reason === null ? "an unknown reason" : FAILURE[reason] ?? reason.toLowerCase().replaceAll("_", " ");
/** A planned run this late has been missed. */
const OVERDUE_MS = 60 * 60 * 1000;

/** One state per account, worst first. A recent attempt never makes old data look fresh. */
export function healthOf(account: AccountHealth, status: AccountStatus | undefined, now: Date, allowance?: string, outboundHeld = false): Health {
  const calm = (tone: Health["tone"], label: string, detail: string): Health => ({ tone, label, detail, attention: false, stale: false, refreshable: false });
  const alert = (tone: Health["tone"], label: string, detail: string): Health => ({ tone, label, detail, attention: true, stale: true, refreshable: false });
  switch (account.connectionStatus) {
    case "REAUTH_REQUIRED": if (account.loginPending) return alert("warn", "Login saved, not checked", "Collection has stopped until the saved login is checked. Stored history stays available."); return alert("bad", "Reconnect required", "Collection has stopped. Stored history stays available.");
    case "DISCONNECTED": if (account.loginPending) return { ...calm("neutral", "Login saved, not checked", "Collection stays off until the saved login is checked. Stored history stays available."), stale: true }; return { ...calm("neutral", "Disconnected", "Collection is off. Stored history stays available."), stale: true };
    case "MANUAL_ONLY": return account.credentialHealth === "USABLE" ? calm("neutral", "Login saved, not verified", "The profile has not been read. Counts come from manual entry.") : calm("neutral", "Manual entry", "Counts are entered or imported by hand and are self-reported.");
    case "PAUSED": return alert("warn", "Paused", "Collection is paused. Stored history stays available.");
    case "BUDGET_PAUSED": return alert("warn", "Paused by the usage allowance", "Collection resumes when the allowance does.");
    case "DELETING": return calm("neutral", "Being removed", "This account is being deleted.");
  }
  if (!status) return alert("warn", "Status unavailable", "Collection status could not be read.");
  if (status.source.state !== "AVAILABLE") return alert("warn", "Source turned off", "This installation does not collect from this source. Nothing new arrives until an operator turns it on.");
  if (outboundHeld) return alert("warn", "Paused by the operator", "Calls to outside services are on hold. Nothing new is collected until the operator ends the hold.");
  if (status.heldUntil && Date.parse(status.heldUntil) > now.getTime()) return alert("warn", "On hold", "The provider asked for a pause.");
  if ((allowance !== undefined && allowance !== "AVAILABLE") || status.purposes.some((item) => item.lastPlanOutcome?.startsWith("BUDGET_PAUSED"))) return alert("warn", "Paused by the usage allowance", "No provider allowance is available, so nothing new is collected.");
  const posts = status.purposes.find((item) => item.purpose === (status.source.postCountsWith ?? "POST_METRICS"));
  if (status.purposes.some((item) => item.lastOutcome === "FAILED")) {
    const failed = status.purposes.find((item) => item.lastOutcome === "FAILED")!;
    return { ...alert("warn", "Last attempt failed", `${PURPOSE_LABEL[failed.purpose]}: ${failureText(failed.lastFailureReason)}.`), refreshable: true };
  }
  if (status.purposes.some((item) => item.nextRunAt && !item.inFlight && now.getTime() - Date.parse(item.nextRunAt) > OVERDUE_MS)) return { ...alert("warn", "Collection overdue", "A planned run has not happened."), refreshable: true };
  const running = status.purposes.find((item) => item.lastOutcome === "RUNNING");
  if (running) return running.lastAttemptAt && now.getTime() - Date.parse(running.lastAttemptAt) > OVERDUE_MS ? alert("warn", "A run has not finished", `${PURPOSE_LABEL[running.purpose]}: it started long ago and stored nothing since.`) : { ...calm("neutral", "Collecting now", "A run has started and has not finished."), refreshable: true };
  if (!posts?.lastSuccessAt) return { ...calm("neutral", "Waiting for the first collection", "Nothing has been collected yet."), refreshable: true };
  if (status.purposes.some((item) => item.lastOutcome === "PARTIAL")) return { ...alert("warn", "Partly collected", "The last run did not return everything that was asked for."), stale: false, refreshable: true };
  return { ...calm("good", "Collecting", "The last run succeeded."), refreshable: true };
}

export const handleOf = (account: { displayHandle: string | null; displayName?: string | null; accountId: string; platform?: string }): string => account.platform === "linkedin" && linkedInAddress(account.displayHandle) ? linkedInAddress(account.displayHandle)! : account.displayHandle ? `@${account.displayHandle.replace(/^@/, "")}` : account.displayName ?? `Account ${account.accountId.slice(0, 8)}`;
export const PLATFORM_LABEL: Record<string, string> = { x: "X", linkedin: "LinkedIn", instagram: "Instagram", reddit: "Reddit" };
