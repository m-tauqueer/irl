import { formatCount, formatHours, formatRate, formatSigned, formatUtcDay, reasonText } from "./format.ts";
import { metricLabel } from "./instagram.ts";

export type Subject = ({ type: "post"; postId: string } | { type: "account_period"; accountId: string; from: string; to: string }) & { label: string; accountLabel: string | null; removed: boolean };
export type Availability = { status: "ON" } | { status: "BUSY" } | { status: "OFF"; reason: string };
export interface ReportRequestRow { requestId: string; state: "QUEUED" | "RUNNING" | "FAILED"; failure: string | null; subject: Subject; requestedAt: string; updatedAt: string; mine: boolean }
export interface ReportRow { reportId: string; subject: Subject | null; asOf: string; generatedAt: string; provider: string | null; model: string | null }
export interface ReportOverview { availability: Availability; writer: { provider: string; model: string } | null; requests: ReportRequestRow[]; reports: ReportRow[] }
export interface Fact { evidenceId: string; kind: string; metric: string; status: string; values: Record<string, string | number | null>; direction: "UP" | "DOWN" | "FLAT" | null; observedAt: string | null; snapshotIds: string[] }
export interface Claim { text: string; evidenceIds: string[] }
export type ReportView = { mayDelete: boolean } & (
  | { kind: "FACTS"; reportId: string }
  | { kind: "WITHDRAWN"; reportId: string; subject: Subject; generatedAt: string }
  | {
    kind: "REPORT"; reportId: string; subject: Subject; platform?: string | null; facts: Fact[]; limitations: string[]; sources: Array<{ sourceKind: string }>; analysis: { algorithmVersion: string; cohortVersion: string }; policyVersion: string; template: string;
    report: { summary: Claim; observations: Claim[]; hypotheses: Array<Claim & { limitation: string }>; suggestions: Claim[]; limitations: string[] };
    generatedAt: string; asOf: string; latestObservedAt: string | null; knowledgeCutoffAt: string; freshness: "CURRENT" | "NEWER_DATA" | "SOURCES_CHANGED"; lastCollectionFailedAt: string | null;
    provider: string; model: string; usage: { inputTokens?: number | null; outputTokens?: number | null; costMicros?: string };
  });

export const WRITER_LABEL: Record<string, string> = { claude: "Claude", openai: "OpenAI" };
export function subjectTitle(subject: Subject): string {
  return subject.type === "post" ? `Post report: ${subject.label}` : `Account report: ${subject.label}`;
}
export function subjectRange(subject: Subject): string | null {
  return subject.type === "post" ? subject.accountLabel : `${formatUtcDay(`${subject.from}T00:00:00Z`)} to ${formatUtcDay(`${subject.to}T00:00:00Z`)} (UTC)`;
}

const OFF: Record<string, { title: string; text: string }> = {
  AI_DISABLED: { title: "AI reports are off", text: "This installation has no AI provider set up." },
  LIVE_DISPATCH_OFF: { title: "AI reports are off", text: "An AI provider is set up, but the operator has not allowed it to be called." },
  OUTBOUND_HOLD: { title: "AI reports are paused", text: "The operator has paused every call to outside services. Stored reports stay readable." },
  RATE_CARD_MISSING: { title: "AI reports are paused", text: "The operator's price list is missing or out of date, so the cost of a report cannot be limited." },
  LIMITS_UNSET: { title: "AI reports are off for this scope", text: "The operator has not set a usage limit above 0 here." },
  LIMIT_REACHED: { title: "The AI limit is used up", text: "No new report can be requested until the operator raises the limit. Stored reports stay readable." },
};
export const offText = (reason: string): { title: string; text: string } => OFF[reason] ?? OFF.AI_DISABLED!;

/**
 * Whether another report fits, for everybody in the scope. No amounts: one operator key serves every scope, so what is
 * left also tells what the others used (decision 0029). Null while reports are off for another reason, which is said elsewhere.
 */
export function allowance(availability: Availability, active: number): { tone: "good" | "neutral" | "warn"; state: string; text: string } | null {
  if (availability.status === "ON") return { tone: "good", state: "Room for another report", text: "A report about very much data can still be refused." };
  if (availability.status === "BUSY") return { tone: "neutral", state: "Room, but wait for a report to finish", text: "Only a few can be written at the same time." };
  if (availability.reason !== "LIMIT_REACHED") return null;
  return { tone: "warn", state: "Limit reached", text: active > 0 ? "A report in progress may use less than was set aside for it, so look again when it ends." : "Deleting a report does not give room back." };
}

/** Said beside "Try again", because each try is another call. */
const USED = "The call counts against the AI limit.";
const FAILURE: Record<string, { text: string; retry: boolean }> = {
  UNCERTAIN: { text: "The provider's answer did not arrive. The call may have been charged, so it was not sent again and stays counted.", retry: true },
  REFUSED: { text: `The model declined to write this report. ${USED}`, retry: true },
  TRUNCATED: { text: `The answer was cut off, so nothing was stored. ${USED}`, retry: true },
  MALFORMED: { text: `The answer did not have the required form, so nothing was stored. ${USED}`, retry: true },
  INVENTED_EVIDENCE: { text: `The answer cited evidence that does not exist, so nothing was stored. ${USED}`, retry: true },
  UNSUPPORTED_NUMBER: { text: `The answer wrote its own numbers, so nothing was stored. ${USED}`, retry: true },
  UNSUPPORTED_CLAIM: { text: `The answer claimed something the data cannot show, so nothing was stored. ${USED}`, retry: true },
  UNSAFE_TEXT: { text: `The answer contained links, code or hidden characters, so nothing was stored. ${USED}`, retry: true },
  CONTRADICTS_FACTS: { text: `The answer said something that the measured facts do not prove, so nothing was stored. ${USED}`, retry: true },
  RATE_LIMITED: { text: "The provider asked for a pause and the report ran out of tries. Nothing was charged.", retry: true },
  NOT_SENT: { text: "The provider could not be reached. Nothing was charged.", retry: true },
  REJECTED: { text: "The provider refused the request. The operator should check the key and model.", retry: false },
  ACCESS_LOST: { text: "The person who asked no longer has access to this scope.", retry: true },
  SOURCE_REMOVED: { text: "The post or account was removed before the report was finished.", retry: false },
  EVIDENCE_CHANGED: { text: "The data or the connection changed before the report was finished.", retry: true },
  POLICY_BLOCKED: { text: "Collected platform data arrived on this account. It may not be sent to a model.", retry: false },
  SETTINGS_CHANGED: { text: "The operator changed the AI settings before the report was written.", retry: true },
  AI_OFF: { text: "The operator turned AI reports or all outside calls off before this one was sent.", retry: true },
  LIMIT_REACHED: { text: "The usage limit was reached before this report was sent.", retry: true },
  WORKER_FAILED: { text: "The report was not finished by the worker. No text was received.", retry: true },
};
export const failureOf = (code: string | null): { text: string; retry: boolean } => FAILURE[code ?? ""] ?? { text: "The report could not be finished.", retry: true };

const LIMITATION: Record<string, string> = {
  NO_CAUSE: "These counts show what happened, not why.",
  SELF_REPORTED: "The counts were entered or imported by hand. The platform has not confirmed them.",
  MISSING_METRICS: "Some counts were never recorded. They are missing, not 0.",
  LATEST_READING_NOT_EXACT: "The newest reading of some counts is approximate or missing, so an older exact one is used.",
  SPEED_NOT_MEASURABLE: "Some counts have fewer than two comparable readings, so they have no speed.",
  COUNT_WENT_DOWN: "A count went down between readings. The platform or a correction can cause that.",
  BASELINE_INSUFFICIENT: "Fewer than 10 earlier posts can be compared at the same age, so there is no typical value for some counts.",
  BASELINE_ZERO: "The typical earlier post had 0 at this age, so there is no ratio for some counts.",
  BASELINE_UNAVAILABLE: "Some counts cannot be compared with earlier posts.",
  ENGAGEMENT_RATE_UNAVAILABLE: "There is no engagement rate, because impressions or another part of it is missing or 0.",
  TOTALS_ARE_LIFETIME: "Totals add up each post's lifetime count. They are not what was gained in the period.",
  POSTS_LEFT_OUT: "Some posts are left out of some figures, because they lack an exact or comparable reading.",
  FOLLOWERS_NOT_ATTRIBUTED: "A change in followers cannot be credited to a post.",
};
export const limitationText = (code: string): string => LIMITATION[code] ?? reasonText(code);

const show = (value: string | number | null | undefined): string => value === null || value === undefined ? "unknown" : formatCount(value);
const rate = (value: string | number | null | undefined): string => formatRate(Number(value));
const percent = (value: string | number): string => `${Number(value) > 0 ? "+" : ""}${rate(value)}%`;
const plural = (value: string | number | null | undefined, word: string): string => `${show(value)} ${word}${Number(value) === 1 ? "" : "s"}`;

/** One measured fact in words. Every number a report shows comes from here, never from the model's text. */
export function factText(fact: Fact, platform?: string | null): { label: string; value: string; note: string | null } {
  const { values: v } = fact;
  const base = fact.metric.split(".").at(-1)!;
  const metric = base === "core_engagements_per_impression" ? "Engagement rate" : metricLabel(platform ?? undefined, base);
  // Reason codes use the shared storage name of the count.
  const reason = (code: string) => { const text = reasonText(code); return metricLabel(platform ?? undefined, "replies") === "Comments" ? text.replace(/^replies\b/, "comments") : text; };
  const left = Number(v.postsLeftOut) > 0 ? `; ${plural(v.postsLeftOut, "post")} left out` : "";
  const unavailable = (label: string) => ({ label, value: "Not available", note: reason(fact.status) });
  switch (fact.kind) {
    case "COUNT": return { label: metric, value: show(v.count), note: null };
    case "SPEED": return { label: `${metric} per hour`, value: rate(v.perHour), note: `over ${formatHours(Number(v.intervalHours))}${fact.status === "COUNTER_DECREASE" ? "; the count went down" : ""}` };
    case "SPEED_CHANGE": return { label: `Change in ${metric.toLowerCase()} per hour`, value: `${rate(v.perHourSquared)} /h²`, note: `between two intervals over ${formatHours(Number(v.spanHours))}` };
    case "COUNT_COMPARISON": case "SPEED_COMPARISON": {
      const label = `${metric}${fact.kind === "SPEED_COMPARISON" ? " per hour" : ""} against earlier posts at the same age`;
      if (fact.status === "BASELINE_INSUFFICIENT") return { label, value: "Too few posts", note: `${show(v.comparedPosts)} can be compared; ${show(v.requiredPosts)} are needed` };
      if (fact.status !== "AVAILABLE") return unavailable(label);
      const amount = (value: string | number | null | undefined) => fact.kind === "SPEED_COMPARISON" ? `${rate(value)}/h` : show(value);
      return { label, value: `${Number(v.multiple).toFixed(2)}×`, note: `${amount(v.current)} against a median of ${amount(v.median)} in ${plural(v.comparedPosts, "post")}${v.ageHours == null ? "" : ` at ${formatHours(Number(v.ageHours))} old`}${v.differencePercent == null ? "" : `; ${percent(v.differencePercent)}`}${v.percentile == null ? "" : `; ranks above ${rate(v.percentile)}% of them, ties counting half`}` };
    }
    case "ENGAGEMENT_RATE": case "PERIOD_ENGAGEMENT_RATE": return fact.status === "AVAILABLE" ? { label: metric, value: `${rate(v.percent)}%`, note: `${show(v.engagements)} core engagements ÷ ${show(v.impressions)} impressions${v.posts === undefined ? "" : ` in ${plural(v.posts, "post")}${left}`}` } : unavailable(metric);
    case "PERIOD_TOTAL": return { label: `${metric}, lifetime total of posts published in the period`, value: show(v.total), note: `${plural(v.posts, "post")}${left}` };
    case "PERIOD_CHANGE": return { label: `${metric}, change during the period`, value: formatSigned(v.netChange ?? "0"), note: `${plural(v.posts, "post")}${left}` };
    case "FOLLOWER_CHANGE": return { label: "Followers, change during the period", value: formatSigned(v.netChange ?? "0"), note: `from ${show(v.start)} to ${show(v.end)}${v.elapsedHours == null ? "" : ` in ${formatHours(Number(v.elapsedHours))}`}${v.percent == null ? "" : `; ${percent(v.percent)}`}` };
    default: return unavailable(fact.metric.startsWith("period_change.") ? `${metric}, change during the period` : fact.metric.startsWith("period_total.") ? `${metric}, lifetime total` : metric);
  }
}
