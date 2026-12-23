export const ANALYTICS_SCHEMA = "analytics-facts-v1";
export const ANALYTICS_ALGORITHM = "analytics-v3";
export const MIN_COHORT = 10;
export const COHORT_LOOKBACK = 100;
export const COHORT_LIMIT = 30;

export type FactStatus = "AVAILABLE" | "UNAVAILABLE" | "MISSING_COMPONENT" | "COUNTER_DECREASE" | "BASELINE_INSUFFICIENT" | "BASELINE_ZERO";

export interface CountPoint {
  id: string;
  observedAt: Date;
  collectedAt: Date;
  value: number | null;
  exactValue?: string | null;
  sourceVersion?: string;
  exact: boolean;
  trust: "API_VERIFIED" | "SELF_REPORTED";
  supersedesId?: string | null;
}

export interface RateFact {
  status: FactStatus;
  value: number | null;
  elapsedHours: number | null;
  startId: string | null;
  endId: string | null;
  /** Acceleration only: the observation shared by its two intervals. */
  middleId?: string;
}

const HOUR_MS = 60 * 60 * 1000;

export function roundFact(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function coreEngagement(components: Array<number | null>): { status: FactStatus; value: number | null } {
  if (components.some((component) => component === null)) return { status: "MISSING_COMPONENT", value: null };
  return { status: "AVAILABLE", value: components.reduce<number>((sum, component) => sum + (component ?? 0), 0) };
}

export function engagementRate(numerator: number | null, denominator: number | null, denominatorName: "impressions" | "views" | "reach"): { status: FactStatus; value: number | null; denominator: typeof denominatorName } {
  if (numerator === null || denominator === null) return { status: "MISSING_COMPONENT", value: null, denominator: denominatorName };
  if (denominator === 0) return { status: "UNAVAILABLE", value: null, denominator: denominatorName };
  return { status: "AVAILABLE", value: roundFact(numerator / denominator), denominator: denominatorName };
}

/**
 * The one order of stored readings: observation time, then the time it was learned, then id. At one instant the last
 * one in this order is the reading. SQL uses the same order: observed_at, collected_at, id.
 */
export function compareReadings(left: { id: string; observedAt: Date; collectedAt: Date }, right: { id: string; observedAt: Date; collectedAt: Date }): number {
  return left.observedAt.getTime() - right.observedAt.getTime() || left.collectedAt.getTime() - right.collectedAt.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

export function visiblePoints(points: CountPoint[], asOf: Date, knowledgeCutoffAt: Date): CountPoint[] {
  const visible = points.filter((point) => point.observedAt.getTime() <= asOf.getTime() && point.collectedAt.getTime() <= knowledgeCutoffAt.getTime());
  const superseded = new Set(visible.map((point) => point.supersedesId).filter((id): id is string => Boolean(id)));
  return visible
    .filter((point) => point.exact && point.value !== null && !superseded.has(point.id))
    .sort(compareReadings);
}

export function netVelocity(points: CountPoint[]): RateFact {
  const exact = points.filter((point) => point.exact && point.value !== null);
  if (exact.length < 2) return { status: "UNAVAILABLE", value: null, elapsedHours: null, startId: null, endId: null };
  const end = exact.at(-1)!;
  const start = [...exact].reverse().find((point) => point.observedAt.getTime() < end.observedAt.getTime() && point.trust === end.trust && point.sourceVersion === end.sourceVersion);
  if (!start || start.value === null || end.value === null) return { status: "UNAVAILABLE", value: null, elapsedHours: null, startId: start?.id ?? null, endId: end.id };
  const elapsedHours = (end.observedAt.getTime() - start.observedAt.getTime()) / HOUR_MS;
  if (elapsedHours <= 0) return { status: "UNAVAILABLE", value: null, elapsedHours: 0, startId: start.id, endId: end.id };
  const delta = pointDelta(start, end);
  return { status: delta < 0 ? "COUNTER_DECREASE" : "AVAILABLE", value: roundFact(delta / elapsedHours), elapsedHours: roundFact(elapsedHours), startId: start.id, endId: end.id };
}

export function acceleration(points: CountPoint[]): RateFact {
  const exact = points.filter((point) => point.exact && point.value !== null);
  if (exact.length < 3) return { status: "UNAVAILABLE", value: null, elapsedHours: null, startId: null, endId: null };
  const third = exact.at(-1)!;
  const compatible = exact.filter((point) => point.trust === third.trust && point.sourceVersion === third.sourceVersion);
  const second = [...compatible].reverse().find((point) => point.observedAt.getTime() < third.observedAt.getTime());
  const first = second ? [...compatible].reverse().find((point) => point.observedAt.getTime() < second.observedAt.getTime()) : undefined;
  if (!first || !second || first.value === null || second.value === null || third.value === null) return { status: "UNAVAILABLE", value: null, elapsedHours: null, startId: null, endId: null };
  const firstHours = (second.observedAt.getTime() - first.observedAt.getTime()) / HOUR_MS;
  const secondHours = (third.observedAt.getTime() - second.observedAt.getTime()) / HOUR_MS;
  if (firstHours <= 0 || secondHours <= 0) return { status: "UNAVAILABLE", value: null, elapsedHours: null, startId: first.id, endId: third.id };
  const firstDelta = pointDelta(first, second);
  const secondDelta = pointDelta(second, third);
  const firstVelocity = firstDelta / firstHours;
  const secondVelocity = secondDelta / secondHours;
  if (firstDelta < 0 || secondDelta < 0) return { status: "COUNTER_DECREASE", value: null, elapsedHours: null, startId: first.id, endId: third.id };
  const midpointDelta = (firstHours + secondHours) / 2;
  return { status: "AVAILABLE", value: roundFact((secondVelocity - firstVelocity) / midpointDelta), elapsedHours: roundFact(firstHours + secondHours), startId: first.id, middleId: second.id, endId: third.id };
}

function pointDelta(start: CountPoint, end: CountPoint): number {
  if (start.exactValue != null && end.exactValue != null) return Number(BigInt(end.exactValue) - BigInt(start.exactValue));
  return end.value! - start.value!;
}

export function ageToleranceMs(ageMs: number): number {
  return Math.max(5 * 60 * 1000, Math.min(2 * HOUR_MS, 0.1 * ageMs));
}

/** Versioned cohort defaults (METRICS.md section 7). Changing any value requires a new version. */
export const COHORT_VERSION = "cohort-v2";
export const COHORT_DEFAULTS = {
  version: COHORT_VERSION,
  lookbackPosts: COHORT_LOOKBACK,
  samplePosts: COHORT_LIMIT,
  minimumPosts: MIN_COHORT,
  ageTolerance: "max(5 minutes, min(2 hours, 0.10 * age))",
  velocityDurationTolerance: 0.2,
  interpolation: false,
} as const;

export type CohortExclusion = "NO_OBSERVATION_AT_AGE" | "INCOMPATIBLE_SOURCE" | "COUNTER_DECREASE" | "INTERVAL_MISMATCH";
export type CohortStatus = "AVAILABLE" | "BASELINE_INSUFFICIENT" | "UNAVAILABLE";

/** One post and its stored observations of one metric. Points carry their own trust/source segment. */
export interface CohortPost {
  id: string;
  publishedAt: Date;
  points: CountPoint[];
}

export interface CohortReference {
  postId: string;
  startSnapshotId: string | null;
  snapshotId: string;
  /** Decimal string for counts; a rounded rate per hour for velocity. */
  value: string | number;
  ageDifferenceMs: number;
}

export interface SameAgeCohort {
  version: typeof COHORT_VERSION;
  kind: "count" | "velocity";
  status: CohortStatus;
  reason: string | null;
  current: { startSnapshotId: string | null; snapshotId: string; value: string | number; ageMs: number; intervalMs: number | null; segment: string } | null;
  toleranceMs: number | null;
  /** Velocity only: tolerance at the interval start age (toleranceMs is at the end age). */
  startToleranceMs: number | null;
  candidateCount: number;
  examined: number;
  excluded: Record<CohortExclusion, number>;
  references: CohortReference[];
}

/**
 * Compatibility segment for cohorts. CountPoint.sourceVersion is "<source_version>:<metric_schema_version>".
 * Official observations are segmented by adapter source version and metric schema. Self-reported manual
 * entries, CSV imports and their corrections are one explicitly mapped segment per metric schema, so a
 * correction (always written as manual) stays comparable with the imported value it replaces.
 */
export function sourceSegment(point: CountPoint): string {
  const version = point.sourceVersion ?? "";
  if (point.trust === "SELF_REPORTED") return `SELF_REPORTED|self-reported:${version.includes(":") ? version.slice(version.indexOf(":") + 1) : version}`;
  return `${point.trust}|${version}`;
}

function exactBig(point: CountPoint): bigint {
  return point.exactValue != null ? BigInt(point.exactValue) : BigInt(point.value!);
}

function exactText(point: CountPoint): string {
  return point.exactValue ?? String(point.value);
}

/** Nearest compatible point to the target age within tolerance; ties go to the earlier observation. No interpolation; negative ages are never used. */
function nearestAtAge(points: CountPoint[], publishedAt: Date, ageMs: number): CountPoint | undefined {
  const target = publishedAt.getTime() + ageMs;
  const tolerance = ageToleranceMs(ageMs);
  return points
    .filter((point) => point.observedAt.getTime() >= publishedAt.getTime() && Math.abs(point.observedAt.getTime() - target) <= tolerance)
    .sort((left, right) => Math.abs(left.observedAt.getTime() - target) - Math.abs(right.observedAt.getTime() - target)
      || left.observedAt.getTime() - right.observedAt.getTime()
      || compareReadings(right, left))[0];
}

/** True when the chosen observation is below any earlier compatible observation (a flagged counter decrease or correction). */
function isDecreasePoint(points: CountPoint[], chosen: CountPoint): boolean {
  const value = exactBig(chosen);
  return points.some((point) => point.observedAt.getTime() < chosen.observedAt.getTime() && exactBig(point) > value);
}

/** True when any observation in (start, end] is below an observation earlier than it in [start, end]; such an interval is not positive growth. */
function intervalHasDecrease(points: CountPoint[], start: CountPoint, end: CountPoint): boolean {
  const window = points.filter((point) => point.observedAt.getTime() >= start.observedAt.getTime() && point.observedAt.getTime() <= end.observedAt.getTime());
  if (exactBig(end) < exactBig(start)) return true;
  return window.some((later) => window.some((earlier) => earlier.observedAt.getTime() < later.observedAt.getTime() && exactBig(earlier) > exactBig(later)));
}

/** The latest point in the one reading order. */
function latestPoint(points: CountPoint[]): CountPoint | undefined {
  return [...points].sort(compareReadings).at(-1);
}

function emptyExclusions(): Record<CohortExclusion, number> {
  return { NO_OBSERVATION_AT_AGE: 0, INCOMPATIBLE_SOURCE: 0, COUNTER_DECREASE: 0, INTERVAL_MISMATCH: 0 };
}

function earlierCandidates(current: CohortPost, references: CohortPost[]): CohortPost[] {
  return references
    .filter((post) => post.id !== current.id && post.publishedAt.getTime() < current.publishedAt.getTime())
    .sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime() || right.id.localeCompare(left.id))
    .slice(0, COHORT_LOOKBACK);
}

function unavailable(kind: "count" | "velocity", reason: string, candidateCount = 0): SameAgeCohort {
  return { version: COHORT_VERSION, kind, status: "UNAVAILABLE", reason, current: null, toleranceMs: null, startToleranceMs: null, candidateCount, examined: 0, excluded: emptyExclusions(), references: [] };
}

/**
 * Same-age cumulative-count cohort (METRICS.md section 7). The caller supplies references that
 * already share the current post's scope, account, platform and post kind. Every point must be
 * visible at asOf (observedAt) and knowledgeCutoffAt (collectedAt); this function enforces it again.
 */
export function selectSameAgeCohort(input: { current: CohortPost; references: CohortPost[]; asOf: Date; knowledgeCutoffAt: Date }): SameAgeCohort {
  const currentPoints = visiblePoints(input.current.points, input.asOf, input.knowledgeCutoffAt);
  const latest = latestPoint(currentPoints);
  if (!latest) return unavailable("count", "NO_EXACT_CURRENT_OBSERVATION");
  // METRICS section 7: the comparison is as of the target observation, so references observed after it are not used.
  const targetAt = latest.observedAt;
  const ageMs = latest.observedAt.getTime() - input.current.publishedAt.getTime();
  if (ageMs < 0) return unavailable("count", "NEGATIVE_AGE");
  const segment = sourceSegment(latest);
  const candidates = earlierCandidates(input.current, input.references);
  const excluded = emptyExclusions();
  const references: CohortReference[] = [];
  let examined = 0;
  for (const post of candidates) {
    if (references.length >= COHORT_LIMIT) break;
    examined += 1;
    const visible = visiblePoints(post.points, targetAt, input.knowledgeCutoffAt);
    const compatible = visible.filter((point) => sourceSegment(point) === segment);
    const chosen = nearestAtAge(compatible, post.publishedAt, ageMs);
    if (!chosen) {
      excluded[nearestAtAge(visible, post.publishedAt, ageMs) ? "INCOMPATIBLE_SOURCE" : "NO_OBSERVATION_AT_AGE"] += 1;
      continue;
    }
    if (isDecreasePoint(compatible, chosen)) {
      excluded.COUNTER_DECREASE += 1;
      continue;
    }
    references.push({ postId: post.id, startSnapshotId: null, snapshotId: chosen.id, value: exactText(chosen), ageDifferenceMs: chosen.observedAt.getTime() - post.publishedAt.getTime() - ageMs });
  }
  return {
    version: COHORT_VERSION,
    kind: "count",
    status: references.length < MIN_COHORT ? "BASELINE_INSUFFICIENT" : "AVAILABLE",
    reason: references.length < MIN_COHORT ? "FEWER_THAN_MINIMUM_REFERENCES" : null,
    current: { startSnapshotId: null, snapshotId: latest.id, value: exactText(latest), ageMs, intervalMs: null, segment },
    toleranceMs: ageToleranceMs(ageMs),
    startToleranceMs: null,
    candidateCount: candidates.length,
    examined,
    excluded,
    references,
  };
}

/** Same-age matched-interval velocity cohort: both endpoint ages within tolerance, duration within 20%. */
export function selectSameAgeVelocityCohort(input: { current: CohortPost; references: CohortPost[]; asOf: Date; knowledgeCutoffAt: Date }): SameAgeCohort {
  const currentPoints = visiblePoints(input.current.points, input.asOf, input.knowledgeCutoffAt);
  const rate = netVelocity(currentPoints);
  if (rate.status === "COUNTER_DECREASE") return unavailable("velocity", "CURRENT_COUNTER_DECREASE");
  if (rate.status !== "AVAILABLE" || rate.startId === null || rate.endId === null || rate.value === null) return unavailable("velocity", "NO_CURRENT_INTERVAL");
  const start = currentPoints.find((point) => point.id === rate.startId)!;
  const end = currentPoints.find((point) => point.id === rate.endId)!;
  const startAge = start.observedAt.getTime() - input.current.publishedAt.getTime();
  const endAge = end.observedAt.getTime() - input.current.publishedAt.getTime();
  if (startAge < 0) return unavailable("velocity", "NEGATIVE_AGE");
  const duration = end.observedAt.getTime() - start.observedAt.getTime();
  const segment = sourceSegment(end);
  const candidates = earlierCandidates(input.current, input.references);
  const excluded = emptyExclusions();
  const references: CohortReference[] = [];
  let examined = 0;
  for (const post of candidates) {
    if (references.length >= COHORT_LIMIT) break;
    examined += 1;
    const visible = visiblePoints(post.points, end.observedAt, input.knowledgeCutoffAt);
    const compatible = visible.filter((point) => sourceSegment(point) === segment);
    const first = nearestAtAge(compatible, post.publishedAt, startAge);
    const second = nearestAtAge(compatible, post.publishedAt, endAge);
    if (!first || !second) {
      const anyFirst = nearestAtAge(visible, post.publishedAt, startAge);
      const anySecond = nearestAtAge(visible, post.publishedAt, endAge);
      excluded[anyFirst && anySecond ? "INCOMPATIBLE_SOURCE" : "NO_OBSERVATION_AT_AGE"] += 1;
      continue;
    }
    const historical = second.observedAt.getTime() - first.observedAt.getTime();
    if (historical <= 0 || Math.abs(historical - duration) / duration > COHORT_DEFAULTS.velocityDurationTolerance) {
      excluded.INTERVAL_MISMATCH += 1;
      continue;
    }
    if (intervalHasDecrease(compatible, first, second)) {
      excluded.COUNTER_DECREASE += 1;
      continue;
    }
    const delta = exactBig(second) - exactBig(first);
    references.push({ postId: post.id, startSnapshotId: first.id, snapshotId: second.id, value: roundFact(Number(delta) / (historical / HOUR_MS)), ageDifferenceMs: second.observedAt.getTime() - post.publishedAt.getTime() - endAge });
  }
  return {
    version: COHORT_VERSION,
    kind: "velocity",
    status: references.length < MIN_COHORT ? "BASELINE_INSUFFICIENT" : "AVAILABLE",
    reason: references.length < MIN_COHORT ? "FEWER_THAN_MINIMUM_REFERENCES" : null,
    current: { startSnapshotId: start.id, snapshotId: end.id, value: rate.value, ageMs: endAge, intervalMs: duration, segment },
    toleranceMs: ageToleranceMs(endAge),
    startToleranceMs: ageToleranceMs(startAge),
    candidateCount: candidates.length,
    examined,
    excluded,
    references,
  };
}

export interface CountComparison {
  status: "AVAILABLE" | "BASELINE_INSUFFICIENT" | "BASELINE_ZERO";
  cohortSize: number;
  baseline: string | null;
  multiplier: number | null;
  changePercent: number | null;
  percentile: number | null;
}

/** Median, relative change and midrank percentile on exact integer counts (decimal strings), without float rounding of the counts. */
export function compareCountWithCohort(current: string, sample: string[]): CountComparison {
  if (sample.length < MIN_COHORT) return { status: "BASELINE_INSUFFICIENT", cohortSize: sample.length, baseline: null, multiplier: null, changePercent: null, percentile: null };
  const value = BigInt(current);
  const sorted = sample.map((item) => BigInt(item)).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  // The median is twiceMedian / 2, kept exact (counts are integers, so the median ends in .0 or .5).
  const twiceMedian = sorted.length % 2 === 1 ? 2n * sorted[mid]! : sorted[mid - 1]! + sorted[mid]!;
  const baseline = twiceMedian % 2n === 0n ? (twiceMedian / 2n).toString() : `${twiceMedian / 2n}.5`;
  const less = sorted.filter((item) => item < value).length;
  const equal = sorted.filter((item) => item === value).length;
  const percentile = roundFact(100 * (less + 0.5 * equal) / sorted.length);
  if (twiceMedian === 0n) return { status: "BASELINE_ZERO", cohortSize: sorted.length, baseline: "0", multiplier: null, changePercent: null, percentile };
  return {
    status: "AVAILABLE",
    cohortSize: sorted.length,
    baseline,
    multiplier: roundFact(Number(2n * value) / Number(twiceMedian)),
    changePercent: roundFact(100 * Number(2n * value - twiceMedian) / Number(twiceMedian)),
    percentile,
  };
}

export function compareWithCohort(current: number, sample: number[]): { status: FactStatus; cohortSize: number; baseline: number | null; multiplier: number | null; changePercent: number | null; percentile: number | null } {
  if (sample.length < MIN_COHORT) return { status: "BASELINE_INSUFFICIENT", cohortSize: sample.length, baseline: null, multiplier: null, changePercent: null, percentile: null };
  const sorted = [...sample].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  const baseline = sorted.length % 2 === 1 ? sorted[mid]! : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const less = sample.filter((value) => value < current).length;
  const equal = sample.filter((value) => value === current).length;
  const percentile = roundFact(100 * (less + 0.5 * equal) / sample.length);
  if (baseline === 0) return { status: "BASELINE_ZERO", cohortSize: sample.length, baseline: 0, multiplier: null, changePercent: null, percentile };
  return { status: "AVAILABLE", cohortSize: sample.length, baseline: roundFact(baseline), multiplier: roundFact(current / baseline), changePercent: roundFact(100 * (current - baseline) / baseline), percentile };
}

export function followerChange(start: number | null, end: number | null, elapsedHours: number): { status: FactStatus; net: number | null; velocity: number | null; percent: number | null } {
  if (start === null || end === null || elapsedHours <= 0) return { status: "UNAVAILABLE", net: null, velocity: null, percent: null };
  const net = end - start;
  return { status: "AVAILABLE", net, velocity: roundFact(net / elapsedHours), percent: start > 0 ? roundFact(100 * net / start) : null };
}

export function portfolioSum(posts: Array<{ id: string; latest: number | null; numerator: number | null; denominator: number | null }>): { posts: number; lifetimeSum: number | null; excluded: number; weightedRate: number | null } {
  const counted = new Map<string, { latest: number | null; numerator: number | null; denominator: number | null }>();
  for (const post of posts) counted.set(post.id, post);
  let lifetimeSum = 0;
  let any = false;
  let numerator = 0;
  let denominator = 0;
  let excluded = 0;
  for (const post of counted.values()) {
    if (post.latest !== null) {
      lifetimeSum += post.latest;
      any = true;
    }
    if (post.numerator === null || post.denominator === null || post.denominator === 0) excluded += 1;
    else {
      numerator += post.numerator;
      denominator += post.denominator;
    }
  }
  return { posts: counted.size, lifetimeSum: any ? lifetimeSum : null, excluded, weightedRate: denominator > 0 ? roundFact(numerator / denominator) : null };
}

export function postFacts(input: { points: CountPoint[]; asOf: Date; knowledgeCutoffAt: Date; engagement: Array<number | null>; impressions: number | null }): { value: number | null; velocity: RateFact; acceleration: RateFact; engagementRate: ReturnType<typeof engagementRate> } {
  const visible = visiblePoints(input.points, input.asOf, input.knowledgeCutoffAt);
  const latest = visible.at(-1);
  return {
    value: latest?.value ?? null,
    velocity: netVelocity(visible),
    acceleration: acceleration(visible),
    engagementRate: engagementRate(coreEngagement(input.engagement).value, input.impressions, "impressions"),
  };
}

/** Versioned formula metadata returned with every analytics response so a reader can see how each number was made. */
export const ANALYTICS_FORMULAS = {
  schemaVersion: ANALYTICS_SCHEMA,
  algorithmVersion: ANALYTICS_ALGORITHM,
  cohortVersion: COHORT_VERSION,
  reference: "docs/METRICS.md",
  definitions: {
    value: "Latest exact stored lifetime count observed at or before asOf and learned at or before knowledgeCutoffAt. Missing is not zero.",
    velocityPerHour: "(value(t2) - value(t1)) / elapsed hours between the latest exact observation and the latest earlier observation from the same trust and source version. One observation has no velocity.",
    accelerationPerHourSquared: "(velocity2 - velocity1) / (midpoint2 - midpoint1) over three compatible exact observations; unavailable across a counter decrease. An interval estimate, not an instantaneous derivative.",
    coreEngagements: "X: likes + replies + reposts, every component exact at the same observation. A missing component makes the total unavailable.",
    readingOrder: "Readings are ordered by observation time, then the time they were learned, then id. At one instant the last one is the reading.",
    engagementRate: "core engagements / impressions at the latest observation that has likes, replies, reposts and impressions exact. Both sides always come from that one observation. Unavailable when impressions is missing or 0. Not a unique-user percentage and not clamped to 100%.",
    cohort: "Up to 30 of the 100 most recent earlier posts from the same account and post kind (unclassified posts form one kind); each reference uses its exact observation nearest the current post age within max(5 min, min(2 h, 10% of age)), ties to the earlier one, no interpolation, never before publication, and never observed after the current observation or learned after the knowledge cutoff. Sources must match: official observations by adapter source version and metric schema; self-reported manual entries, imports and their corrections by metric schema. A chosen value below an earlier observation of that post is a counter decrease and is excluded. Fewer than 10 references returns BASELINE_INSUFFICIENT.",
    velocityCohort: "Both interval endpoint ages matched with the same tolerance; the historical interval may differ from the current one by at most 20%; intervals containing a counter decrease are excluded.",
    comparison: "baseline = median; relative multiplier = current / baseline; change = 100 * (current - baseline) / baseline; percentile = 100 * (less + 0.5 * equal) / n. A zero baseline returns BASELINE_ZERO.",
    lifetimeTotals: "Sum over posts published in the window of each post's latest exact value at or before the window end, once per post and separately for each metric. When the newest reading of a metric is approximate or missing, an older exact one is used, and the posts this applies to are counted. A post without any exact value is counted as missing with its reason, never as zero. These are lifetime totals, not activity received in the window.",
    windowChange: "Per post and metric: the latest exact value in the window minus the latest exact value at or before the window start, both from the same source segment (the cohort rule: official by source and schema version, self-reported by schema version). Posts without an exact value on either side are excluded with the reason, not treated as zero. The start can be older than the window: startObservedRange says when it was read, and postsStartedLongBefore counts the posts whose start is earlier than the window start by more than one window length or 7 days, whichever is smaller.",
    weightedEngagementRate: "Sum of core engagements / sum of impressions, each post at its latest observation at or before the window end that has likes, replies, reposts and impressions exact, with impressions above 0; other posts are excluded and counted.",
    growthSinceFirst: "Per post and metric: the latest exact value at or before the window end minus the first exact value, both from the same source segment. The overview adds this up only for posts whose first exact reading is inside the window, so it never includes a post already covered by a reading at the window start, and it is never added to windowChange. Posts with one exact reading are excluded, not treated as zero.",
    previousPeriod: "The window of equal length that ends where this one starts, measured as of its own end, so posts are compared at similar ages. A percentage is given only when both periods have exact values for at least 80% of their posts (or follower readings spanning at least 80% of the period) and both figures are above 0.",
    followerChange: "followers(t2) - followers(t1): t2 is the last exact observation in the window, t1 the first exact observation in the window from the same source segment. Same-instant duplicates count once. Growth percent needs a positive start. Net change only; it does not attribute follows to any post.",
  },
  notCalculated: ["score", "projection", "followerConversion", "uniqueReach"],
} as const;

/** Share of posts, or of the period, that must be measured on both sides before two periods are compared. */
export const PERIOD_MIN_COVERAGE = 0.8;

export type PeriodStatus = "AVAILABLE" | "NO_CURRENT_VALUE" | "NO_PREVIOUS_VALUE" | "CURRENT_COVERAGE_TOO_LOW" | "PREVIOUS_COVERAGE_TOO_LOW" | "CURRENT_NOT_ABOVE_ZERO" | "PREVIOUS_NOT_ABOVE_ZERO";
export interface PeriodSide { value: string | null; /** 0 to 1. */ coverage: number }

/** Relative change between two periods, or the reason there is none. A ratio across 0 or a change of sign says nothing. Counts stay exact until the final ratio. */
export function comparePeriods(current: PeriodSide, previous: PeriodSide): { status: PeriodStatus; changePercent: number | null } {
  const none = (status: PeriodStatus) => ({ status, changePercent: null });
  if (current.value === null) return none("NO_CURRENT_VALUE");
  if (previous.value === null) return none("NO_PREVIOUS_VALUE");
  if (current.coverage < PERIOD_MIN_COVERAGE) return none("CURRENT_COVERAGE_TOO_LOW");
  if (previous.coverage < PERIOD_MIN_COVERAGE) return none("PREVIOUS_COVERAGE_TOO_LOW");
  const before = BigInt(previous.value);
  if (before <= 0n) return none("PREVIOUS_NOT_ABOVE_ZERO");
  if (BigInt(current.value) <= 0n) return none("CURRENT_NOT_ABOVE_ZERO");
  return { status: "AVAILABLE", changePercent: roundFact(100 * Number(BigInt(current.value) - before) / Number(before)) };
}
