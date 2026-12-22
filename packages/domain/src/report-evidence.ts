import { createHash } from "node:crypto";
import { callsRepliesComments, gapReason } from "./report-reasons.js";

/**
 * AI input policy. One entry per acquisition source; anything that is not listed exactly is denied. A source that is
 * PENDING blocks every report that touches it, including mixed bundles: a transformed, aggregated or renamed fact keeps
 * the policy of the data it came from. Changing an entry requires a new version, which also retires cached reports.
 */
export const REPORT_POLICY_VERSION = "ai-input-policy-v2";
export type PolicyDecision = "ALLOW" | "PENDING" | "DENY";
interface PolicyRule { decision: PolicyDecision; trust: string | null; basis: string }
export const AI_INPUT_POLICY: Readonly<Record<string, Readonly<PolicyRule>>> = Object.freeze({
  MANUAL: Object.freeze({ decision: "ALLOW", trust: "SELF_REPORTED", basis: "Entered by the scope's own members. Counts and times only." }),
  IMPORT: Object.freeze({ decision: "ALLOW", trust: "SELF_REPORTED", basis: "Uploaded by the scope's own members. Counts and times only." }),
  OFFICIAL_API: Object.freeze({ decision: "PENDING", trust: null, basis: "No platform permission for external model processing is recorded (docs/PROVIDER_CAPABILITIES.md)." }),
});

export function permitSource(source: { sourceKind: string; trust: string }): PolicyDecision {
  const rule = Object.hasOwn(AI_INPUT_POLICY, source.sourceKind) ? AI_INPUT_POLICY[source.sourceKind] : undefined;
  if (!rule) return "DENY";
  // A label that contradicts its trust level is not evidence of permission.
  if (rule.decision === "ALLOW" && source.trust !== rule.trust) return "DENY";
  return rule.decision;
}

export type ReportSubject =
  | { type: "post"; postId: string }
  /** `from` and `to` are the requested UTC days, both included. */
  | { type: "account_period"; accountId: string; from: string; to: string };

/** Where one stored record came from. Observations and post records are both listed; a post's times are data too. */
export interface LineageRecord { scopeId: string; id: string; record: "POST_OBSERVATION" | "ACCOUNT_OBSERVATION" | "POST" | "PROVIDER_CALL" | "IDENTITY_CHECK"; sourceKind: string; trust: string }

export type FactKind = "COUNT" | "MISSING" | "SPEED" | "SPEED_CHANGE" | "COUNT_COMPARISON" | "SPEED_COMPARISON" | "ENGAGEMENT_RATE" | "PERIOD_TOTAL" | "PERIOD_CHANGE" | "PERIOD_ENGAGEMENT_RATE" | "FOLLOWER_CHANGE";
export type Direction = "UP" | "DOWN" | "FLAT";
export interface FactDraft {
  kind: FactKind;
  metric: string;
  /** AVAILABLE, or the engine's reason code. */
  status: string;
  /** Engine numbers only; counts stay exact decimal strings. */
  values: Record<string, string | number | null>;
  /** Change: sign of the change. Comparison: above or below the typical earlier post. */
  direction: Direction | null;
  observedAt: string | null;
  snapshotIds: string[];
}
export interface EvidenceFact extends FactDraft { evidenceId: string }

export interface EvidenceBundle {
  bundleVersion: string;
  policyVersion: string;
  scopeId: string;
  accountId: string;
  accountGeneration: number;
  /** Decides what the reply count is called. Absent in bundles stored before `report-evidence-v2`; never sent to a model. */
  platform?: string;
  subject: ReportSubject;
  /** The deterministic analysis every fact was taken from. */
  analysis: { schemaVersion: string; algorithmVersion: string; cohortVersion: string; resultHash: string };
  asOf: string;
  knowledgeCutoffAt: string;
  /** Newest observation behind any fact. Not the time the report was written. */
  latestObservedAt: string | null;
  sources: Array<{ sourceKind: string; trust: string }>;
  facts: EvidenceFact[];
  /** What the data cannot show, decided by the engine so its disclosure never depends on a model. */
  limitations: string[];
}

export const REPORT_BUNDLE_VERSION = "report-evidence-v2";
export const EVIDENCE_LIMITS = Object.freeze({ facts: 40, snapshotIds: 6000, citations: 20_000, inputBytes: 16_384 });
const TOKEN = /^[A-Za-z0-9_.:+-]{1,80}$/;

export type BundleRefusal = "CROSS_SCOPE" | "UNKNOWN_LINEAGE" | "POLICY_BLOCKED" | "NO_EVIDENCE" | "TOO_LARGE" | "INVALID_FACT";
export type BundleResult = { ok: true; bundle: EvidenceBundle; fingerprint: string } | { ok: false; reason: BundleRefusal };

/** Builds the immutable input of one report, or says why there is none. Refuses the whole bundle; it never drops a fact to pass. */
export function buildEvidenceBundle(input: Omit<EvidenceBundle, "bundleVersion" | "policyVersion" | "sources" | "facts" | "latestObservedAt" | "platform"> & { platform: string; facts: FactDraft[]; lineage: LineageRecord[] }): BundleResult {
  const { facts: drafts, lineage, ...rest } = input;
  if (lineage.some((record) => record.scopeId !== input.scopeId)) return { ok: false, reason: "CROSS_SCOPE" };
  const known = new Set(lineage.map((record) => record.id));
  if (lineage.length === 0 || drafts.some((fact) => fact.snapshotIds.some((id) => !known.has(id)) || (fact.status === "AVAILABLE" && fact.snapshotIds.length === 0))) return { ok: false, reason: "UNKNOWN_LINEAGE" };
  if (lineage.some((record) => permitSource(record) !== "ALLOW")) return { ok: false, reason: "POLICY_BLOCKED" };
  if (!drafts.some((fact) => fact.status === "AVAILABLE")) return { ok: false, reason: "NO_EVIDENCE" };
  // Facts carry engine codes and numbers only. Free text (names, handles, post text, display strings) has no field here.
  for (const fact of drafts) {
    const texts = [fact.kind, fact.metric, fact.status, ...Object.keys(fact.values)];
    const badValue = Object.values(fact.values).some((value) => typeof value === "string" ? !/^-?\d{1,30}(\.\d{1,10})?$/.test(value) : value !== null && !Number.isFinite(value));
    if (texts.some((text) => !TOKEN.test(text)) || badValue) return { ok: false, reason: "INVALID_FACT" };
  }
  if (drafts.length > EVIDENCE_LIMITS.facts || drafts.reduce((sum, fact) => sum + fact.snapshotIds.length, 0) > EVIDENCE_LIMITS.citations || new Set(drafts.flatMap((fact) => fact.snapshotIds)).size > EVIDENCE_LIMITS.snapshotIds) return { ok: false, reason: "TOO_LARGE" };
  const sources = [...new Map(lineage.map(({ sourceKind, trust }) => [`${sourceKind}|${trust}`, { sourceKind, trust }])).entries()].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, source]) => source);
  const bundle: EvidenceBundle = structuredClone({
    ...rest,
    bundleVersion: REPORT_BUNDLE_VERSION,
    policyVersion: REPORT_POLICY_VERSION,
    limitations: [...new Set(input.limitations)].sort(),
    latestObservedAt: drafts.map((fact) => fact.observedAt).filter((at): at is string => at !== null).sort().at(-1) ?? null,
    sources,
    facts: drafts.map((fact, index) => ({ ...fact, snapshotIds: [...new Set(fact.snapshotIds)].sort(), evidenceId: `E${index + 1}` })),
  });
  if (Buffer.byteLength(JSON.stringify(modelInput(bundle))) > EVIDENCE_LIMITS.inputBytes) return { ok: false, reason: "TOO_LARGE" };
  return { ok: true, bundle: freeze(bundle), fingerprint: evidenceFingerprint(bundle) };
}

/** What a model may see: evidence ids, engine codes and numbers. No scope, account, post, snapshot or person is named. */
export function modelInput(bundle: EvidenceBundle): Record<string, unknown> {
  // The model sees the platform's own word, not the shared storage name.
  const word = (code: string) => callsRepliesComments(bundle.platform) ? code.replace("replies", "comments").replace("REPLIES", "COMMENTS") : code;
  return {
    subject: bundle.subject.type === "post" ? "one post" : "one account over a period",
    period: bundle.subject.type === "post" ? null : { from: bundle.subject.from, to: bundle.subject.to },
    dataObservedUntil: bundle.latestObservedAt,
    dataOrigin: "self-reported",
    facts: bundle.facts.map(({ evidenceId, kind, metric, status, values, direction, observedAt }) => ({ evidenceId, kind, metric: word(metric), status: word(status), direction, observedAt, values, ...(status === "AVAILABLE" || status === "COUNTER_DECREASE" ? {} : { reason: gapReason(status, bundle.platform) }) })),
    knownLimitations: bundle.limitations,
  };
}

/** Key order never changes the hash, so a bundle read back from jsonb still matches. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => (left < right ? -1 : 1)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const contentHash = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const evidenceFingerprint = (bundle: EvidenceBundle): string => contentHash(bundle);
/** Whether rebuilt evidence equals stored evidence. A bundle stored before platforms were recorded is compared in its own shape. */
export function sameEvidence(rebuilt: EvidenceBundle, stored: EvidenceBundle, storedHash: string): boolean {
  return evidenceFingerprint(stored.platform === undefined ? { ...rebuilt, platform: undefined, bundleVersion: stored.bundleVersion } : rebuilt) === storedHash;
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
