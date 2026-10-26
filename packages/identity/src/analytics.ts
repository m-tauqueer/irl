import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import {
  ANALYTICS_ALGORITHM, ANALYTICS_FORMULAS, ANALYTICS_SCHEMA, COHORT_DEFAULTS, COHORT_LOOKBACK, COHORT_VERSION, acceleration, compareCountWithCohort, compareWithCohort, coreEngagement,
  followerChange, netVelocity, portfolioSum, postFacts, roundFact, selectSameAgeCohort, selectSameAgeVelocityCohort, visiblePoints,
  type CohortPost, type CountPoint, type SameAgeCohort,
} from "@ca/domain";
import { POST_METRICS, cohortCandidates, effectiveRows, exactMetric, metricPoints, metricReason, referenceSnapshots, scopedPost, snapshotsFor, type PostMetric, type ScopedPost, type SnapshotRow } from "./analytics-points.js";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

export function assertAnalyticsRange(from: Date, to: Date): void {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_RANGE_MS) {
    throw new ContractError("VALIDATION_ERROR");
  }
}

function numberOrNull(value: string | null): number | null {
  return value === null ? null : Number(value);
}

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
  return {
    metric,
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
      endSnapshotId: accel.endId,
    },
    cohort: cohortSummary(cohorts.count),
    velocityCohort: cohortSummary(cohorts.velocity),
  };
}

function engagementRateFacts(evidence: LoadedPostEvidence, asOf: Date, knowledgeCutoffAt: Date) {
  const latest = effectiveRows(evidence.rows, asOf, knowledgeCutoffAt).at(-1);
  const base = { denominator: "impressions" as const, snapshotId: latest?.id ?? null, observedAt: latest?.observed_at.toISOString() ?? null };
  if (!latest) return { ...base, status: "UNAVAILABLE", reason: "NO_OBSERVATION", numerator: null, denominatorValue: null, rate: null, percent: null };
  const numerator = exactMetric(latest, "core_engagements", evidence.post.platform);
  const denominatorValue = exactMetric(latest, "impressions", evidence.post.platform);
  if (numerator === null) return { ...base, status: "MISSING_COMPONENT", reason: metricReason(latest, "core_engagements", evidence.post.platform), numerator: null, denominatorValue, rate: null, percent: null };
  if (denominatorValue === null) return { ...base, status: "MISSING_COMPONENT", reason: `DENOMINATOR_${metricReason(latest, "impressions", evidence.post.platform)}`, numerator, denominatorValue: null, rate: null, percent: null };
  if (BigInt(denominatorValue) === 0n) return { ...base, status: "UNAVAILABLE", reason: "ZERO_DENOMINATOR", numerator, denominatorValue, rate: null, percent: null };
  const rate = Number(numerator) / Number(denominatorValue);
  return { ...base, status: "AVAILABLE", reason: null, numerator, denominatorValue, rate: roundFact(rate), percent: roundFact(100 * rate) };
}

async function postRows(client: pg.PoolClient, scopeId: string, postId: string) {
  const post = await client.query<{ platform: string }>(
    `SELECT scope_accounts.platform FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id
     WHERE posts.id = $1 AND posts.scope_id = $2 AND posts.deletion_state = 'ACTIVE'`,
    [postId, scopeId],
  );
  if (!post.rows[0]) throw new ContractError("NOT_FOUND");
  const rows = await client.query<{ id: string; observed_at: Date; collected_at: Date; likes: string | null; replies: string | null; reposts: string | null; impressions: string | null; quality: string; metric_metadata: Record<string, { quality?: string }>; source_version: string; metric_schema_version: string; supersedes_snapshot_id: string | null; trust: "API_VERIFIED" | "SELF_REPORTED" }>(
    `SELECT id, observed_at, collected_at, likes::text, replies::text, reposts::text, impressions::text, quality, metric_metadata, source_version, metric_schema_version, supersedes_snapshot_id, trust
     FROM post_snapshots WHERE post_id = $1 AND scope_id = $2`,
    [postId, scopeId],
  );
  return { platform: post.rows[0].platform, rows: rows.rows };
}

export async function loadPostAnalytics(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string; asOf: Date; knowledgeCutoffAt: Date },
) {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const loaded = await postRows(client, input.scopeId, input.postId);
    const evidence = await loadPostEvidence(client, input.scopeId, input.postId, input.asOf, input.knowledgeCutoffAt);
    const points: CountPoint[] = loaded.rows.map((row) => ({
      id: row.id,
      observedAt: row.observed_at,
      collectedAt: row.collected_at,
      value: numberOrNull(row.likes),
      exactValue: row.likes,
      sourceVersion: `${row.source_version}:${row.metric_schema_version}`,
      exact: (row.metric_metadata.likes?.quality ?? row.quality) === "EXACT" && row.likes !== null,
      trust: row.trust,
      supersedesId: row.supersedes_snapshot_id,
    }));
    const visible = loaded.rows.filter((row) => row.observed_at <= input.asOf && row.collected_at <= input.knowledgeCutoffAt);
    const superseded = new Set(visible.map((row) => row.supersedes_snapshot_id));
    const latest = visible.filter((row) => !superseded.has(row.id)).sort((left, right) => left.observed_at.getTime() - right.observed_at.getTime() || left.collected_at.getTime() - right.collected_at.getTime() || left.id.localeCompare(right.id)).at(-1);
    const exactLatest = visiblePoints(points, input.asOf, input.knowledgeCutoffAt).at(-1);
    const engagement = loaded.platform === "x" ? [numberOrNull(latest?.likes ?? null), numberOrNull(latest?.replies ?? null), numberOrNull(latest?.reposts ?? null)] : [null];
    const impressions = numberOrNull(latest?.impressions ?? null);
    const core = coreEngagement(engagement);
    const coreExact = loaded.platform === "x" && latest?.likes != null && latest.replies != null && latest.reposts != null
      ? BigInt(latest.likes) + BigInt(latest.replies) + BigInt(latest.reposts) : null;
    const facts = postFacts({ points, asOf: input.asOf, knowledgeCutoffAt: input.knowledgeCutoffAt, engagement, impressions });
    const metrics = Object.fromEntries(POST_METRICS.map((metric) => [metric, metricFacts(evidence, metric, input.asOf, input.knowledgeCutoffAt)])) as Record<PostMetric, ReturnType<typeof metricFacts>>;
    const evidenceIds = new Set<string>();
    for (const metric of Object.values(metrics)) {
      for (const id of [metric.snapshotId, metric.velocity.startSnapshotId, metric.velocity.endSnapshotId, metric.acceleration.startSnapshotId, metric.acceleration.endSnapshotId, ...cohortEvidence(metric.cohort), ...cohortEvidence(metric.velocityCohort)]) if (id) evidenceIds.add(id);
    }
    const rate = engagementRateFacts(evidence, input.asOf, input.knowledgeCutoffAt);
    if (rate.snapshotId && rate.status !== "UNAVAILABLE") evidenceIds.add(rate.snapshotId);
    for (const id of facts.velocity.startId && facts.velocity.endId ? [facts.velocity.startId, facts.velocity.endId] : []) evidenceIds.add(id);
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      postId: input.postId,
      asOf: input.asOf.toISOString(),
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      // Legacy likes-based fields (analytics-v2); the per-metric facts are under `metrics`.
      metric: loaded.platform === "x" ? "x.likes.cumulative" : "manual.likes.cumulative",
      coreEngagement: coreExact === null ? null : Number.isSafeInteger(Number(coreExact)) ? Number(coreExact) : coreExact.toString(),
      coreEngagementStatus: core.status,
      value: exactLatest?.exactValue ?? null,
      velocityPerHour: facts.velocity.value,
      velocityStatus: facts.velocity.status,
      intervalHours: facts.velocity.elapsedHours,
      accelerationPerHourSquared: facts.acceleration.value,
      accelerationStatus: facts.acceleration.status,
      engagementRate: facts.engagementRate.value,
      engagementRateStatus: facts.engagementRate.status,
      denominator: facts.engagementRate.denominator,
      evidenceIds: [facts.velocity.startId, facts.velocity.endId].filter((id): id is string => Boolean(id)),
      post: { accountId: evidence.post.accountId, platform: evidence.post.platform, postKind: evidence.post.postKind, publishedAt: evidence.post.publishedAt?.toISOString() ?? null },
      metrics,
      engagement: rate,
      evidenceSnapshotIds: [...evidenceIds].sort(),
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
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

export async function audienceChange(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; from: Date; to: Date },
) {
  assertAnalyticsRange(input.from, input.to);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const account = await client.query("SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (account.rowCount !== 1) throw new ContractError("NOT_FOUND");
    const rows = await client.query<{ observed_at: Date; followers: string | null }>(
      `SELECT DISTINCT ON (observed_at) observed_at, followers::text FROM account_snapshots
       WHERE account_id = $1 AND scope_id = $2 AND observed_at >= $3 AND observed_at <= $4 AND quality = 'EXACT'
       ORDER BY observed_at, collected_at DESC`,
      [input.accountId, input.scopeId, input.from, input.to],
    );
    const first = rows.rows[0];
    const last = rows.rows.at(-1);
    const startValue = first?.followers == null ? null : Number(first.followers);
    const endValue = last && first && last !== first && last.followers != null ? Number(last.followers) : null;
    const elapsed = first && last ? (last.observed_at.getTime() - first.observed_at.getTime()) / 3600000 : 0;
    const change = followerChange(startValue, endValue, elapsed);
    if (first?.followers != null && last?.followers != null && elapsed > 0) {
      const net = BigInt(last.followers) - BigInt(first.followers);
      return { ...change, net: Number.isSafeInteger(Number(net)) ? Number(net) : net.toString(), velocity: Math.round(Number(net) / elapsed * 10000) / 10000, conversion: null, points: rows.rows.length };
    }
    return { ...change, conversion: null, points: rows.rows.length };
  });
}

export async function overviewTotals(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; from: Date; to: Date },
) {
  assertAnalyticsRange(input.from, input.to);
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; likes: string | null }>(
      `SELECT DISTINCT ON (posts.id) posts.id, post_snapshots.likes::text
       FROM posts JOIN post_snapshots ON post_snapshots.post_id = posts.id AND post_snapshots.scope_id = posts.scope_id
       WHERE posts.scope_id = $1 AND post_snapshots.observed_at >= $2 AND post_snapshots.observed_at <= $3 AND COALESCE(post_snapshots.metric_metadata -> 'likes' ->> 'quality', post_snapshots.quality::text) = 'EXACT'
         AND posts.deletion_state = 'ACTIVE'
         AND NOT EXISTS (SELECT 1 FROM post_snapshots correction WHERE correction.supersedes_snapshot_id = post_snapshots.id AND correction.observed_at <= $3 AND correction.collected_at <= clock_timestamp())
       ORDER BY posts.id, post_snapshots.observed_at DESC, post_snapshots.collected_at DESC, post_snapshots.id`,
      [input.scopeId, input.from, input.to],
    );
    const totals = portfolioSum(rows.rows.map((row) => ({ id: row.id, latest: row.likes === null ? null : Number(row.likes), numerator: null, denominator: null })));
    const values = rows.rows.filter((row) => row.likes !== null);
    const total = values.reduce((sum, row) => sum + BigInt(row.likes!), 0n);
    return { ...totals, lifetimeSum: values.length === 0 ? null : Number.isSafeInteger(Number(total)) ? Number(total) : total.toString() };
  });
}
