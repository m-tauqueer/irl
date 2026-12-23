import type pg from "pg";
import { ContractError, isOptionalMetric, metricsFor } from "@ca/contracts";
import { COHORT_VERSION, buildEvidenceBundle, contentHash, type BundleResult, type Direction, type FactDraft, type LineageRecord, type ReportSubject } from "@ca/domain";
import { postAnalyticsWithin } from "./analytics.js";
import { inEffect } from "./in-effect.js";
import { overviewWithin, type OverviewEvidence } from "./overview.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REPORT_DAYS = 366;

export function parseReportSubject(value: { postId?: string; accountId?: string; from?: unknown; to?: unknown }): ReportSubject {
  if (value.postId && !value.accountId) return { type: "post", postId: value.postId };
  if (!value.accountId || value.postId) throw new ContractError("VALIDATION_ERROR");
  const day = (input: unknown): string => {
    if (typeof input !== "string" || !DAY.test(input)) throw new ContractError("VALIDATION_ERROR");
    const at = new Date(`${input}T00:00:00.000Z`);
    if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== input || at.getTime() < Date.UTC(2000, 0, 1)) throw new ContractError("VALIDATION_ERROR");
    return input;
  };
  const from = day(value.from), to = day(value.to);
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days < 1 || days > MAX_REPORT_DAYS) throw new ContractError("VALIDATION_ERROR");
  return { type: "account_period", accountId: value.accountId, from, to };
}

const sign = (value: string | number | null): Direction | null => value === null ? null : Number(value) > 0 ? "UP" : Number(value) < 0 ? "DOWN" : "FLAT";
const ids = (...values: Array<string | null | undefined>): string[] => values.filter((id): id is string => Boolean(id));

type PostAnalysis = Awaited<ReturnType<typeof postAnalyticsWithin>>;
type Cohort = PostAnalysis["metrics"]["likes"]["cohort"];

function comparison(kind: "COUNT_COMPARISON" | "SPEED_COMPARISON", metric: string, cohort: Cohort, observedAt: string | null, limits: Set<string>): FactDraft[] {
  if (cohort.status !== "AVAILABLE") limits.add(cohort.status === "BASELINE_INSUFFICIENT" ? "BASELINE_INSUFFICIENT" : cohort.status === "BASELINE_ZERO" ? "BASELINE_ZERO" : "BASELINE_UNAVAILABLE");
  if (!cohort.current) return [];
  const available = cohort.status === "AVAILABLE";
  return [{
    kind, metric, status: cohort.status, observedAt,
    values: { current: cohort.current.value, ageHours: cohort.current.ageHours, comparedPosts: cohort.cohortSize, ...(available ? { median: cohort.baseline, multiple: cohort.relativeMultiplier, differencePercent: cohort.relativeChangePercent, percentile: cohort.percentile } : { requiredPosts: 10 }) },
    direction: available ? sign(cohort.relativeChangePercent) : null,
    snapshotIds: ids(cohort.current.startSnapshotId, cohort.current.snapshotId, ...cohort.references.flatMap((reference) => [reference.startSnapshotId, reference.snapshotId])),
  }];
}

/** An optional count nobody ever recorded. It is not missing: the post was never followed by it. */
const neverRecorded = (found: PostAnalysis["metrics"]["likes"], metric: PostAnalysis["metrics"]["likes"]["metric"]): boolean =>
  isOptionalMetric(metric) && found.value === null && !found.latestObservation?.display && ["NO_OBSERVATION", "NOT_RETURNED", "NOT_ENTERED", "UNSUPPORTED"].includes(found.reason ?? "");

/** What the evidence is identified by. Counts that say nothing are left out, so a longer metric list does not make a stored report look out of date. */
function identified(analysis: PostAnalysis): unknown {
  const { platform } = analysis.post;
  return { ...analysis, metrics: Object.fromEntries(metricsFor(platform).filter((metric) => !neverRecorded(analysis.metrics[metric], metric)).map((metric) => [metric, analysis.metrics[metric]])) };
}

function postFacts(analysis: PostAnalysis): { facts: FactDraft[]; limitations: string[] } {
  const limits = new Set<string>(["NO_CAUSE", "SELF_REPORTED"]);
  const facts: FactDraft[] = [];
  // Only what this platform has: a count that cannot exist is not a gap, and the bundle has room for few facts.
  for (const metric of metricsFor(analysis.post.platform)) {
    const found = analysis.metrics[metric];
    if (found.value === null) {
      if (neverRecorded(found, metric)) continue;
      limits.add("MISSING_METRICS");
      facts.push({ kind: "MISSING", metric, status: found.reason ?? "NO_OBSERVATION", values: {}, direction: null, observedAt: found.latestObservation?.observedAt ?? null, snapshotIds: ids(found.latestObservation?.snapshotId) });
      continue;
    }
    // A newer observation without an exact value means the count shown is not the latest reading.
    if (found.latestObservation && found.latestObservation.snapshotId !== found.snapshotId) limits.add("LATEST_READING_NOT_EXACT");
    facts.push({ kind: "COUNT", metric, status: "AVAILABLE", values: { count: found.value }, direction: null, observedAt: found.observedAt, snapshotIds: ids(found.snapshotId) });
    if (found.velocity.perHour === null) limits.add("SPEED_NOT_MEASURABLE");
    else {
      if (found.velocity.status === "COUNTER_DECREASE") limits.add("COUNT_WENT_DOWN");
      facts.push({ kind: "SPEED", metric, status: found.velocity.status, values: { perHour: found.velocity.perHour, intervalHours: found.velocity.intervalHours }, direction: sign(found.velocity.perHour), observedAt: found.observedAt, snapshotIds: ids(found.velocity.startSnapshotId, found.velocity.endSnapshotId) });
    }
    if (found.acceleration.perHourSquared !== null) facts.push({ kind: "SPEED_CHANGE", metric, status: found.acceleration.status, values: { perHourSquared: found.acceleration.perHourSquared, spanHours: found.acceleration.spanHours }, direction: sign(found.acceleration.perHourSquared), observedAt: found.observedAt, snapshotIds: ids(found.acceleration.startSnapshotId, found.acceleration.middleSnapshotId, found.acceleration.endSnapshotId) });
    facts.push(...comparison("COUNT_COMPARISON", metric, found.cohort, found.observedAt, limits), ...comparison("SPEED_COMPARISON", metric, found.velocityCohort, found.observedAt, limits));
  }
  const rate = analysis.engagement;
  if (rate.status !== "AVAILABLE") limits.add("ENGAGEMENT_RATE_UNAVAILABLE");
  else if (rate.usesOlderReading) limits.add("LATEST_READING_NOT_EXACT");
  facts.push({ kind: "ENGAGEMENT_RATE", metric: "core_engagements_per_impression", status: rate.status === "AVAILABLE" ? "AVAILABLE" : rate.reason ?? rate.status, values: rate.status === "AVAILABLE" ? { engagements: rate.numerator, impressions: rate.denominatorValue, percent: rate.percent } : {}, direction: null, observedAt: rate.observedAt, snapshotIds: ids(rate.snapshotId) });
  return { facts, limitations: [...limits] };
}

type Overview = Awaited<ReturnType<typeof overviewWithin>>;
function periodFacts(overview: Overview, evidence: OverviewEvidence): { facts: FactDraft[]; limitations: string[] } {
  const limits = new Set<string>(["NO_CAUSE", "SELF_REPORTED", "TOTALS_ARE_LIFETIME", "FOLLOWERS_NOT_ATTRIBUTED"]);
  const facts: FactDraft[] = [];
  for (const { metrics, posts, weightedEngagementRate: rate } of overview.lifetime) {
    for (const total of metrics) {
      if (total.postsMissing > 0) limits.add("POSTS_LEFT_OUT");
      if (total.postsUsingOlderReading > 0) limits.add("LATEST_READING_NOT_EXACT");
      facts.push(total.total === null
        ? { kind: "MISSING", metric: `period_total.${total.metric}`, status: total.reason ?? "NO_OBSERVATION", values: { posts }, direction: null, observedAt: null, snapshotIds: [] }
        : { kind: "PERIOD_TOTAL", metric: total.metric, status: "AVAILABLE", values: { total: total.total, posts: total.postsWithValue, postsLeftOut: total.postsMissing }, direction: null, observedAt: total.observedRange.max, snapshotIds: evidence.lifetime[total.metric] ?? [] });
    }
    if (rate.postsUsingOlderReading > 0) limits.add("LATEST_READING_NOT_EXACT");
    if (rate.status !== "AVAILABLE") limits.add("ENGAGEMENT_RATE_UNAVAILABLE");
    else if (rate.postsExcluded > 0) limits.add("POSTS_LEFT_OUT");
    facts.push({ kind: "PERIOD_ENGAGEMENT_RATE", metric: "core_engagements_per_impression", status: rate.status === "AVAILABLE" ? "AVAILABLE" : rate.reason ?? rate.status, values: rate.status === "AVAILABLE" ? { engagements: rate.numerator, impressions: rate.denominatorValue, percent: rate.percent, posts: rate.postsIncluded, postsLeftOut: rate.postsExcluded } : {}, direction: null, observedAt: null, snapshotIds: evidence.rate });
  }
  for (const { metrics } of overview.windowChange) for (const change of metrics) {
    const leftOut = Object.values(change.excluded).reduce((sum, count) => sum + count, 0);
    if (leftOut > 0) limits.add("POSTS_LEFT_OUT");
    if (change.postsDecreased > 0) limits.add("COUNT_WENT_DOWN");
    if (change.postsUsingOlderReading > 0) limits.add("LATEST_READING_NOT_EXACT");
    if (change.postsStartedLongBefore > 0) limits.add("CHANGE_COVERS_LONGER_TIME");
    facts.push(change.netChange === null
      ? { kind: "MISSING", metric: `period_change.${change.metric}`, status: change.reason ?? "NO_OBSERVATION", values: {}, direction: null, observedAt: null, snapshotIds: [] }
      : { kind: "PERIOD_CHANGE", metric: change.metric, status: "AVAILABLE", values: { netChange: change.netChange, posts: change.postsWithChange, postsLeftOut: leftOut }, direction: sign(change.netChange), observedAt: change.endObservedRange.max, snapshotIds: evidence.window[change.metric] ?? [] });
  }
  for (const audience of overview.audience) {
    facts.push(audience.net === null
      ? { kind: "MISSING", metric: "period_change.followers", status: audience.reason ?? "NO_OBSERVATION", values: {}, direction: null, observedAt: null, snapshotIds: [] }
      : { kind: "FOLLOWER_CHANGE", metric: "followers", status: "AVAILABLE", values: { netChange: audience.net, start: audience.start!.value, end: audience.end!.value, percent: audience.growthPercent, elapsedHours: audience.elapsedHours }, direction: sign(audience.net), observedAt: audience.end!.observedAt, snapshotIds: ids(audience.start!.snapshotId, audience.end!.snapshotId) });
  }
  if (facts.some((fact) => fact.kind === "MISSING")) limits.add("MISSING_METRICS");
  return { facts, limitations: [...limits] };
}

export interface ReportBoundary { asOf: Date; knowledgeCutoffAt: Date }
export type LoadedEvidence = { result: BundleResult; accountId: string; generation: number; boundary: ReportBoundary | null };

/**
 * Builds the evidence of one report inside the caller's transaction, after the caller authorized the scope. The
 * account and post rows stay locked against deletion and disconnection until that transaction ends.
 *
 * Without a boundary, asOf and the knowledge cutoff are the newest instants already stored, not the time of asking:
 * the same data gives the same evidence whoever asks and whenever, and new data gives new evidence. A replay passes
 * the original boundary.
 *
 * Policy looks at the whole account, at any time, not only at the snapshots a fact cites. Official discovery can
 * replace a hand-entered publication time, an official "not found" can delete a post, and an identity check can merge
 * duplicates, all without a mark on the rows that remain. Any official record or call blocks the account's reports.
 */
export async function loadReportEvidence(client: pg.PoolClient, input: { scopeId: string; subject: ReportSubject; now: Date; boundary?: ReportBoundary }): Promise<LoadedEvidence> {
  const { scopeId, subject, now } = input;
  let accountId = subject.type === "account_period" ? subject.accountId : "";
  if (subject.type === "post") {
    const post = await client.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2", [subject.postId, scopeId]);
    if (!post.rows[0]) throw new ContractError("NOT_FOUND");
    accountId = post.rows[0].account_id;
  }
  // Account before post, the order collection uses.
  const account = await client.query<{ generation: number; connection_status: string }>("SELECT generation, connection_status FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR SHARE", [accountId, scopeId]);
  const owner = account.rows[0];
  if (!owner || owner.connection_status === "DELETING") throw new ContractError("NOT_FOUND");
  if (subject.type === "post") {
    const post = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2 AND account_id = $3 AND deletion_state = 'ACTIVE' FOR SHARE", [subject.postId, scopeId, accountId]);
    if (post.rowCount !== 1) throw new ContractError("NOT_FOUND");
  }
  const refused = (reason: Extract<BundleResult, { ok: false }>["reason"]): LoadedEvidence => ({ result: { ok: false, reason }, accountId, generation: owner.generation, boundary: null });

  const origins = await client.query<{ record: LineageRecord["record"]; id: string; source_kind: string; trust: string }>(
    `SELECT DISTINCT ON (record, source_kind, trust) record, id, source_kind, trust FROM (
       SELECT 'POST' AS record, id, metadata_source AS source_kind, CASE WHEN metadata_source IN ('MANUAL', 'IMPORT') THEN 'SELF_REPORTED' ELSE 'API_VERIFIED' END AS trust FROM posts WHERE account_id = $1 AND scope_id = $2
       UNION ALL SELECT 'POST_OBSERVATION', id, source_kind::text, trust::text FROM post_snapshots WHERE account_id = $1 AND scope_id = $2
       UNION ALL SELECT 'ACCOUNT_OBSERVATION', id, source_kind::text, trust::text FROM account_snapshots WHERE account_id = $1 AND scope_id = $2
       UNION ALL SELECT 'PROVIDER_CALL', id, 'OFFICIAL_API', 'API_VERIFIED' FROM request_attempts WHERE account_id = $1 AND scope_id = $2
       UNION ALL SELECT 'IDENTITY_CHECK', id, 'OFFICIAL_API', 'API_VERIFIED' FROM account_identity_evidence WHERE (account_id = $1 OR target_account_id = $1) AND scope_id = $2
     ) origin ORDER BY record, source_kind, trust, id`,
    [accountId, scopeId],
  );
  const toRecord = (row: { record: LineageRecord["record"]; id: string; source_kind: string; trust: string; scope_id?: string }): LineageRecord => ({ scopeId: row.scope_id ?? scopeId, id: row.id, record: row.record, sourceKind: row.source_kind, trust: row.trust });
  if (origins.rows.length === 0) return refused("NO_EVIDENCE");

  const from = subject.type === "account_period" ? new Date(`${subject.from}T00:00:00.000Z`) : null;
  let boundary = input.boundary;
  if (!boundary) {
    // "As of" is the newest reading that counts. The knowledge cutoff also covers corrections and withdrawals: they are what was learned last.
    const until = subject.type === "account_period" ? new Date(Math.min(Date.parse(`${subject.to}T00:00:00.000Z`) + 86_400_000 - 1, now.getTime())) : now;
    const newest = await client.query<{ as_of: Date | null; cutoff: Date | null }>(
      subject.type === "post"
        ? `SELECT (SELECT max(observed_at) FROM post_snapshots WHERE post_id = $4 AND scope_id = $2 AND observed_at <= $3 AND ${inEffect("post_snapshots")}) AS as_of,
                  GREATEST((SELECT max(collected_at) FROM post_snapshots WHERE account_id = $1 AND scope_id = $2), (SELECT max(discovered_at) FROM posts WHERE account_id = $1 AND scope_id = $2)) AS cutoff`
        : `SELECT GREATEST((SELECT max(observed_at) FROM post_snapshots WHERE account_id = $1 AND scope_id = $2 AND observed_at <= $3 AND ${inEffect("post_snapshots")}),
                           (SELECT max(observed_at) FROM account_snapshots WHERE account_id = $1 AND scope_id = $2 AND observed_at <= $3 AND ${inEffect("account_snapshots")}),
                           (SELECT max(published_at) FROM posts WHERE account_id = $1 AND scope_id = $2 AND published_at <= $3)) AS as_of,
                  GREATEST((SELECT max(collected_at) FROM post_snapshots WHERE account_id = $1 AND scope_id = $2), (SELECT max(collected_at) FROM account_snapshots WHERE account_id = $1 AND scope_id = $2),
                           (SELECT max(discovered_at) FROM posts WHERE account_id = $1 AND scope_id = $2)) AS cutoff`,
      subject.type === "post" ? [accountId, scopeId, until, subject.postId] : [accountId, scopeId, until],
    );
    const { as_of: asOf, cutoff } = newest.rows[0]!;
    if (origins.rows.some((row) => row.source_kind !== "MANUAL" && row.source_kind !== "IMPORT")) return refused("POLICY_BLOCKED");
    if (!asOf || !cutoff || (from && asOf.getTime() <= from.getTime())) return refused("NO_EVIDENCE");
    boundary = { asOf, knowledgeCutoffAt: cutoff };
  }

  let analysis: { schemaVersion: string; algorithmVersion: string };
  let hashed: unknown;
  let drafted: { facts: FactDraft[]; limitations: string[] };
  if (subject.type === "post") {
    const found = await postAnalyticsWithin(client, { scopeId, postId: subject.postId, ...boundary });
    analysis = found;
    hashed = identified(found);
    drafted = postFacts(found);
  } else {
    const evidence: OverviewEvidence = { lifetime: {}, window: {}, rate: [] };
    const found = await overviewWithin(client, { scopeId, accountId, from: from!, to: boundary.asOf, knowledgeCutoffAt: boundary.knowledgeCutoffAt }, evidence);
    analysis = found;
    hashed = found;
    drafted = periodFacts(found, evidence);
  }
  const cited = [...new Set(drafted.facts.flatMap((fact) => fact.snapshotIds))];
  // Looked up by id alone, so a snapshot of another scope would be seen and refused instead of silently missing.
  const lineage = await client.query<{ record: LineageRecord["record"]; id: string; source_kind: string; trust: string; scope_id: string }>(
    `SELECT 'POST_OBSERVATION' AS record, id, source_kind::text, trust::text, scope_id FROM post_snapshots WHERE id = ANY($1::uuid[])
     UNION ALL SELECT 'ACCOUNT_OBSERVATION', id, source_kind::text, trust::text, scope_id FROM account_snapshots WHERE id = ANY($1::uuid[])`,
    [cited],
  );
  const result = buildEvidenceBundle({
    scopeId, accountId, accountGeneration: owner.generation, subject,
    analysis: { schemaVersion: analysis.schemaVersion, algorithmVersion: analysis.algorithmVersion, cohortVersion: COHORT_VERSION, resultHash: contentHash(hashed) },
    asOf: boundary.asOf.toISOString(), knowledgeCutoffAt: boundary.knowledgeCutoffAt.toISOString(),
    facts: drafted.facts, limitations: drafted.limitations, lineage: [...origins.rows.map(toRecord), ...lineage.rows.map(toRecord)],
  });
  return { result, accountId, generation: owner.generation, boundary };
}
