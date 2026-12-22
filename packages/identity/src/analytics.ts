import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  ANALYTICS_ALGORITHM, ANALYTICS_FORMULAS, ANALYTICS_SCHEMA, COHORT_DEFAULTS, COHORT_LOOKBACK, COHORT_VERSION, acceleration, compareCountWithCohort, compareWithCohort,
  netVelocity, roundFact, selectSameAgeCohort, selectSameAgeVelocityCohort, visiblePoints,
  type CohortPost, type CountPoint, type SameAgeCohort,
} from "@ca/domain";
import { POST_METRICS, cohortCandidates, effectiveRows, exactMetric, metricPoints, metricReason, referenceSnapshots, scopedPost, snapshotsFor, type PostMetric, type ScopedPost, type SnapshotRow } from "./analytics-points.js";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";
import { consistentRead } from "./overview.js";

const HOUR_MS = 60 * 60 * 1000;

function hours(ms: number | null): number | null {
  return ms === null ? null : roundFact(ms / HOUR_MS);
}

function metricDefinition(platform: string, metric: PostMetric): string {
  const prefix = platform === "x" ? "x" : "manual";
  return metric === "core_engagements" ? `${prefix}.core_engagements.likes+replies+reposts` : `${prefix}.${metric}.cumulative`;
}

function sourceOf(segment: string | undefined): { trust: string; sourceVersion: string } | null {
  if (!segment) return null;
  const [trust, sourceVersion] = segment.split("|");
  return { trust: trust ?? "", sourceVersion: sourceVersion ?? "" };
}

function velocityReason(points: CountPoint[], status: string): string | null {
  if (status === "AVAILABLE" || status === "COUNTER_DECREASE") return null;
  return points.length < 2 ? "FEWER_THAN_TWO_EXACT_OBSERVATIONS" : "NO_COMPATIBLE_EARLIER_OBSERVATION";
}

function cohortSummary(cohort: SameAgeCohort) {
  const counts = cohort.kind === "count";
  const comparison = cohort.status === "UNAVAILABLE" || !cohort.current
    ? null
    : counts
      ? compareCountWithCohort(String(cohort.current.value), cohort.references.map((reference) => String(reference.value)))
      : compareWithCohort(Number(cohort.current.value), cohort.references.map((reference) => Number(reference.value)));
  const status = comparison ? comparison.status : "UNAVAILABLE";
  return {
    status,
    reason: cohort.reason ?? (status === "BASELINE_ZERO" ? "MEDIAN_IS_ZERO" : null),
    version: cohort.version,
    source: sourceOf(cohort.current?.segment),
    current: cohort.current === null ? null : {
      startSnapshotId: cohort.current.startSnapshotId,
      snapshotId: cohort.current.snapshotId,
      value: cohort.current.value,
      ageHours: hours(cohort.current.ageMs),
      intervalHours: hours(cohort.current.intervalMs),
    },
    toleranceSeconds: cohort.toleranceMs === null ? null : cohort.toleranceMs / 1000,
    startToleranceSeconds: cohort.startToleranceMs === null ? null : cohort.startToleranceMs / 1000,
    candidateCount: cohort.candidateCount,
    examined: cohort.examined,
    excluded: cohort.excluded,
    cohortSize: cohort.references.length,
    baseline: comparison?.baseline ?? null,
    relativeMultiplier: comparison?.multiplier ?? null,
    relativeChangePercent: comparison?.changePercent ?? null,
    percentile: comparison?.percentile ?? null,
    references: cohort.references.map((reference) => ({
      postId: reference.postId,
      startSnapshotId: reference.startSnapshotId,
      snapshotId: reference.snapshotId,
      value: reference.value,
      ageDifferenceSeconds: reference.ageDifferenceMs / 1000,
    })),
  };
}

function cohortEvidence(summary: ReturnType<typeof cohortSummary>): string[] {
  return [summary.current?.startSnapshotId, summary.current?.snapshotId, ...summary.references.flatMap((reference) => [reference.startSnapshotId, reference.snapshotId])].filter((id): id is string => Boolean(id));
}

interface LoadedPostEvidence {
  post: ScopedPost;
  rows: SnapshotRow[];
  references: Array<{ id: string; publishedAt: Date; rows: SnapshotRow[] }>;
}

async function loadPostEvidence(client: pg.PoolClient, scopeId: string, postId: string, asOf: Date, knowledgeCutoffAt: Date): Promise<LoadedPostEvidence> {
  const post = await scopedPost(client, scopeId, postId);
  const candidates = await cohortCandidates(client, scopeId, post, knowledgeCutoffAt, COHORT_LOOKBACK);
  const current = await snapshotsFor(client, scopeId, [post.id], asOf, knowledgeCutoffAt);
  const maxAgeMs = post.publishedAt ? asOf.getTime() - post.publishedAt.getTime() : -1;
  const snapshots = await referenceSnapshots(client, scopeId, candidates, maxAgeMs, asOf, knowledgeCutoffAt);
  return {
    post,
    rows: current.get(post.id) ?? [],
    references: candidates.map((candidate) => ({ ...candidate, rows: snapshots.get(candidate.id) ?? [] })),
  };
}

function cohortsFor(evidence: LoadedPostEvidence, metric: PostMetric, asOf: Date, knowledgeCutoffAt: Date): { count: SameAgeCohort; velocity: SameAgeCohort } {
  if (!evidence.post.publishedAt) {
    const missing = (kind: "count" | "velocity"): SameAgeCohort => ({ version: COHORT_VERSION, kind, status: "UNAVAILABLE", reason: "PUBLISHED_AT_MISSING", current: null, toleranceMs: null, startToleranceMs: null, candidateCount: 0, examined: 0, excluded: { NO_OBSERVATION_AT_AGE: 0, INCOMPATIBLE_SOURCE: 0, COUNTER_DECREASE: 0, INTERVAL_MISMATCH: 0 }, references: [] });
    return { count: missing("count"), velocity: missing("velocity") };
  }
  const current: CohortPost = { id: evidence.post.id, publishedAt: evidence.post.publishedAt, points: metricPoints(evidence.rows, metric, evidence.post.platform) };
  const references: CohortPost[] = evidence.references.map((reference) => ({ id: reference.id, publishedAt: reference.publishedAt, points: metricPoints(reference.rows, metric, evidence.post.platform) }));
  return {
    count: selectSameAgeCohort({ current, references, asOf, knowledgeCutoffAt }),
    velocity: selectSameAgeVelocityCohort({ current, references, asOf, knowledgeCutoffAt }),
  };
}

function metricFacts(evidence: LoadedPostEvidence, metric: PostMetric, asOf: Date, knowledgeCutoffAt: Date) {
  const platform = evidence.post.platform;
  const effective = effectiveRows(evidence.rows, asOf, knowledgeCutoffAt);
  const latestRow = effective.at(-1);
  const points = visiblePoints(metricPoints(evidence.rows, metric, platform), asOf, knowledgeCutoffAt);
  const latest = points.at(-1);
  const latestRowSource = latestRow ? effective.find((row) => row.id === latest?.id) : undefined;
  const velocity = netVelocity(points);
  const accel = acceleration(points);
  const cohorts = cohortsFor(evidence, metric, asOf, knowledgeCutoffAt);
  const display = latestRow && metric !== "core_engagements" ? latestRow.metric_metadata[metric]?.display ?? null : null;
  const count = cohortSummary(cohorts.count);
  // Cold-start state for the UI: no exact value, one exact value (no rate yet), building a baseline (fewer
  // than the minimum references so far), no baseline possible (cohort.reason says why), or ready.
  const dataState = !latest ? "NO_EXACT_OBSERVATION"
    : points.length < 2 ? "SINGLE_OBSERVATION"
      : count.status === "BASELINE_INSUFFICIENT" ? "BUILDING_BASELINE"
        : count.status === "UNAVAILABLE" ? "BASELINE_UNAVAILABLE" : "READY";
  return {
    metric,
    dataState,
    definition: metricDefinition(platform, metric),
    measurement: "LIFETIME_CUMULATIVE",
    value: latest?.exactValue ?? null,
    status: latest ? "AVAILABLE" : "UNAVAILABLE",
    snapshotId: latest?.id ?? null,
    observedAt: latest?.observedAt.toISOString() ?? null,
    source: latestRowSource ? { trust: latestRowSource.trust, sourceKind: latestRowSource.source_kind, sourceVersion: `${latestRowSource.source_version}:${latestRowSource.metric_schema_version}` } : null,
    latestObservation: latestRow ? { snapshotId: latestRow.id, observedAt: latestRow.observed_at.toISOString(), availability: metricReason(latestRow, metric, platform), display } : null,
    reason: latest ? null : latestRow ? metricReason(latestRow, metric, platform) : "NO_OBSERVATION",
    velocity: {
      status: velocity.status,
      reason: velocityReason(points, velocity.status),
      perHour: velocity.value,
      intervalHours: velocity.elapsedHours,
      startSnapshotId: velocity.startId,
      endSnapshotId: velocity.endId,
    },
    acceleration: {
      status: accel.status,
      reason: accel.status === "UNAVAILABLE" ? "FEWER_THAN_THREE_COMPATIBLE_OBSERVATIONS" : null,
      perHourSquared: accel.value,
      spanHours: accel.elapsedHours,
      startSnapshotId: accel.startId,
      middleSnapshotId: accel.middleId ?? null,
      endSnapshotId: accel.endId,
    },
    cohort: count,
    velocityCohort: cohortSummary(cohorts.velocity),
  };
}

function engagementRateFacts(evidence: LoadedPostEvidence, asOf: Date, knowledgeCutoffAt: Date) {
  const platform = evidence.post.platform;
  const effective = effectiveRows(evidence.rows, asOf, knowledgeCutoffAt);
  const newest = effective.at(-1);
  // Both sides of the rate come from one observation: the latest that has every part exact.
  const latest = [...effective].reverse().find((row) => exactMetric(row, "core_engagements", platform) !== null && exactMetric(row, "impressions", platform) !== null) ?? newest;
  const base = { denominator: "impressions" as const, usesOlderReading: latest !== newest, snapshotId: latest?.id ?? null, observedAt: latest?.observed_at.toISOString() ?? null };
  if (!latest) return { ...base, status: "UNAVAILABLE", reason: "NO_OBSERVATION", numerator: null, denominatorValue: null, rate: null, percent: null };
  const numerator = exactMetric(latest, "core_engagements", platform);
  const denominatorValue = exactMetric(latest, "impressions", platform);
  if (numerator === null) return { ...base, status: "MISSING_COMPONENT", reason: metricReason(latest, "core_engagements", evidence.post.platform), numerator: null, denominatorValue, rate: null, percent: null };
  if (denominatorValue === null) return { ...base, status: "MISSING_COMPONENT", reason: `DENOMINATOR_${metricReason(latest, "impressions", evidence.post.platform)}`, numerator, denominatorValue: null, rate: null, percent: null };
  if (BigInt(denominatorValue) === 0n) return { ...base, status: "UNAVAILABLE", reason: "ZERO_DENOMINATOR", numerator, denominatorValue, rate: null, percent: null };
  const rate = Number(numerator) / Number(denominatorValue);
  return { ...base, status: "AVAILABLE", reason: null, numerator, denominatorValue, rate: roundFact(rate), percent: roundFact(100 * rate) };
}

interface PostAnalyticsInput { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date }

export async function loadPostAnalytics(pool: pg.Pool, input: PostAnalyticsInput) {
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    return postAnalyticsWithin(client, input);
  });
}

/** The same analysis inside a caller's transaction. The caller has authorized the scope. */
export async function postAnalyticsWithin(client: pg.PoolClient, input: Omit<PostAnalyticsInput, "actorUserId">) {
  const evidence = await loadPostEvidence(client, input.scopeId, input.postId, input.asOf, input.knowledgeCutoffAt);
  const metrics = Object.fromEntries(POST_METRICS.map((metric) => [metric, metricFacts(evidence, metric, input.asOf, input.knowledgeCutoffAt)])) as Record<PostMetric, ReturnType<typeof metricFacts>>;
  const evidenceIds = new Set<string>();
  for (const metric of Object.values(metrics)) {
    for (const id of [metric.snapshotId, metric.velocity.startSnapshotId, metric.velocity.endSnapshotId, metric.acceleration.startSnapshotId, metric.acceleration.middleSnapshotId, metric.acceleration.endSnapshotId, ...cohortEvidence(metric.cohort), ...cohortEvidence(metric.velocityCohort)]) if (id) evidenceIds.add(id);
  }
  const rate = engagementRateFacts(evidence, input.asOf, input.knowledgeCutoffAt);
  if (rate.snapshotId && rate.status !== "UNAVAILABLE") evidenceIds.add(rate.snapshotId);
  const { likes, core_engagements: core } = metrics;
  return {
    schemaVersion: ANALYTICS_SCHEMA,
    algorithmVersion: ANALYTICS_ALGORITHM,
    scopeId: input.scopeId,
    postId: input.postId,
    asOf: input.asOf.toISOString(),
    knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
    // Likes-based summary kept for saved reports and older clients; the same facts are under `metrics`.
    metric: likes.definition,
    coreEngagement: core.value === null ? null : Number.isSafeInteger(Number(core.value)) ? Number(core.value) : core.value,
    coreEngagementStatus: core.value === null ? "MISSING_COMPONENT" : "AVAILABLE",
    value: likes.value,
    velocityPerHour: likes.velocity.perHour,
    velocityStatus: likes.velocity.status,
    intervalHours: likes.velocity.intervalHours,
    accelerationPerHourSquared: likes.acceleration.perHourSquared,
    accelerationStatus: likes.acceleration.status,
    engagementRate: rate.rate,
    engagementRateStatus: rate.status,
    denominator: rate.denominator,
    evidenceIds: [likes.velocity.startSnapshotId, likes.velocity.endSnapshotId].filter((id): id is string => Boolean(id)),
    post: { accountId: evidence.post.accountId, platform: evidence.post.platform, postKind: evidence.post.postKind, publishedAt: evidence.post.publishedAt?.toISOString() ?? null },
    metrics,
    engagement: rate,
    evidenceSnapshotIds: [...evidenceIds].sort(),
    formula: ANALYTICS_FORMULAS,
    score: null,
    projection: null,
  };
}

/**
 * Same-age cohort detail for one metric of one post: every reference, its snapshot and age difference,
 * candidate and exclusion counts, and the comparison. Pinned to asOf and knowledgeCutoffAt.
 */
export async function loadPostCohort(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; metric: PostMetric; asOf: Date; knowledgeCutoffAt: Date },
) {
  return withTransaction(pool, async (client) => {
    await consistentRead(client);
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const evidence = await loadPostEvidence(client, input.scopeId, input.postId, input.asOf, input.knowledgeCutoffAt);
    const cohorts = cohortsFor(evidence, input.metric, input.asOf, input.knowledgeCutoffAt);
    const count = cohortSummary(cohorts.count);
    const velocity = cohortSummary(cohorts.velocity);
    const evidenceIds = new Set<string>([...cohortEvidence(count), ...cohortEvidence(velocity)]);
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      cohortVersion: COHORT_VERSION,
      scopeId: input.scopeId,
      postId: input.postId,
      accountId: evidence.post.accountId,
      postKind: evidence.post.postKind,
      metric: input.metric,
      definition: metricDefinition(evidence.post.platform, input.metric),
      asOf: input.asOf.toISOString(),
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      defaults: COHORT_DEFAULTS,
      count,
      velocity,
      evidenceSnapshotIds: [...evidenceIds].sort(),
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
}

export async function saveAnalysisReport(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
): Promise<{ reportId: string }> {
  const facts = await loadPostAnalytics(pool, input);
  const reportId = randomUUID();
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    await client.query(
      `INSERT INTO analysis_reports (id, scope_id, subject_type, subject_id, requested_by_user_id, facts_schema_version, algorithm_version, evidence_snapshot_ids, as_of, knowledge_cutoff_at, template_version, input_hash, state, validated_output, usage)
       VALUES ($1, $2, 'post', $3, $4, $5, $6, $7::jsonb, $8, $9, $5, $10, 'READY', $11::jsonb, '{}'::jsonb)`,
      [reportId, input.scopeId, input.postId, input.actorUserId, ANALYTICS_SCHEMA, ANALYTICS_ALGORITHM, JSON.stringify(facts.evidenceSnapshotIds), input.asOf, input.knowledgeCutoffAt, createHash("sha256").update(JSON.stringify(facts)).digest("hex"), JSON.stringify(facts)],
    );
  });
  return { reportId };
}

export async function readAnalysisReport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; reportId: string }): Promise<unknown> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const row = await client.query<{ validated_output: unknown }>(
      "SELECT validated_output FROM analysis_reports WHERE id = $1 AND scope_id = $2",
      [input.reportId, input.scopeId],
    );
    if (!row.rows[0]) throw new ContractError("NOT_FOUND");
    return row.rows[0].validated_output;
  });
}
