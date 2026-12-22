import { buildEvidenceBundle, type EvidenceBundle, type FactDraft, type LineageRecord, type ReportSubject } from "../src/index.js";

export const SNAP = (n: number): string => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const AT = "2026-12-01T10:00:00.000Z";
export const manual = (n: number, extra: Partial<LineageRecord> = {}): LineageRecord => ({ scopeId: "scope-a", id: SNAP(n), record: "POST_OBSERVATION", sourceKind: "MANUAL", trust: "SELF_REPORTED", ...extra });

/** E1 count, E2 rising, E3 falling rate, E4 above typical, E5 too few posts, E6 missing. */
export const FACTS: FactDraft[] = [
  { kind: "COUNT", metric: "likes", status: "AVAILABLE", values: { count: "1490" }, direction: null, observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "SPEED", metric: "likes", status: "AVAILABLE", values: { perHour: 24.5, intervalHours: 4 }, direction: "UP", observedAt: AT, snapshotIds: [SNAP(1), SNAP(2)] },
  { kind: "SPEED_CHANGE", metric: "likes", status: "AVAILABLE", values: { perHourSquared: -3.1, spanHours: 8 }, direction: "DOWN", observedAt: AT, snapshotIds: [SNAP(1), SNAP(2)] },
  { kind: "COUNT_COMPARISON", metric: "likes", status: "AVAILABLE", values: { current: "1490", median: "700", multiple: 2.1286, percentile: 95 }, direction: "UP", observedAt: AT, snapshotIds: [SNAP(2), SNAP(3)] },
  { kind: "COUNT_COMPARISON", metric: "replies", status: "BASELINE_INSUFFICIENT", values: { current: "52", comparedPosts: 3, requiredPosts: 10 }, direction: null, observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "MISSING", metric: "impressions", status: "NOT_RETURNED", values: {}, direction: null, observedAt: AT, snapshotIds: [SNAP(2)] },
];

export function input(extra: Partial<Parameters<typeof buildEvidenceBundle>[0]> = {}): Parameters<typeof buildEvidenceBundle>[0] {
  return {
    scopeId: "scope-a", accountId: "account-a", accountGeneration: 1, platform: "x", subject: { type: "post", postId: "post-a" } as ReportSubject,
    analysis: { schemaVersion: "analytics-facts-v1", algorithmVersion: "analytics-v2", cohortVersion: "cohort-v1", resultHash: "hash" },
    asOf: AT, knowledgeCutoffAt: AT, limitations: ["NO_CAUSE", "SELF_REPORTED"], facts: FACTS, lineage: [manual(1), manual(2), manual(3)], ...extra,
  };
}

export function bundle(extra: Partial<Parameters<typeof buildEvidenceBundle>[0]> = {}): EvidenceBundle {
  const built = buildEvidenceBundle(input(extra));
  if (!built.ok) throw new Error(built.reason);
  return built.bundle;
}

export const GOOD = {
  summary: { text: "Likes on this post are above the typical earlier post at the same age.", evidenceIds: ["E4"] },
  observations: [{ text: "Likes grew over the latest measured interval.", evidenceIds: ["E2"] }, { text: "That growth slowed from one interval to the next.", evidenceIds: ["E3"] }],
  hypotheses: [{ text: "The topic may have matched what followers look for.", limitation: "The topic of the post was not measured.", evidenceIds: ["E4"] }],
  suggestions: [{ text: "Try the same format at another time of day and compare the results at the same age.", evidenceIds: ["E4"] }],
  limitations: ["Impressions were not recorded, so there is no engagement rate."],
};

export const openaiBody = (text: string, extra: Record<string, unknown> = {}) => ({ id: "resp_1", object: "response", status: "completed", error: null, incomplete_details: null, output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }], usage: { input_tokens: 900, input_tokens_details: { cached_tokens: 100 }, output_tokens: 300, output_tokens_details: { reasoning_tokens: 80 }, total_tokens: 1200 }, ...extra });
export const claudeBody = (text: string, extra: Record<string, unknown> = {}) => ({ id: "msg_1", type: "message", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text }], stop_reason: "end_turn", stop_details: null, usage: { input_tokens: 800, cache_creation_input_tokens: 60, cache_read_input_tokens: 40, output_tokens: 300 }, ...extra });
