export const ANALYTICS_SCHEMA = "analytics-facts-v1";
export const ANALYTICS_ALGORITHM = "analytics-v2";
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

export function visiblePoints(points: CountPoint[], asOf: Date, knowledgeCutoffAt: Date): CountPoint[] {
  const visible = points.filter((point) => point.observedAt.getTime() <= asOf.getTime() && point.collectedAt.getTime() <= knowledgeCutoffAt.getTime());
  const superseded = new Set(visible.map((point) => point.supersedesId).filter((id): id is string => Boolean(id)));
  return visible
    .filter((point) => point.exact && point.value !== null && !superseded.has(point.id))
    .sort((left, right) => left.observedAt.getTime() - right.observedAt.getTime() || left.id.localeCompare(right.id));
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
  return { status: "AVAILABLE", value: roundFact((secondVelocity - firstVelocity) / midpointDelta), elapsedHours: roundFact(firstHours + secondHours), startId: first.id, endId: third.id };
}

function pointDelta(start: CountPoint, end: CountPoint): number {
  if (start.exactValue != null && end.exactValue != null) return Number(BigInt(end.exactValue) - BigInt(start.exactValue));
  return end.value! - start.value!;
}

export function ageToleranceMs(ageMs: number): number {
  return Math.max(5 * 60 * 1000, Math.min(2 * HOUR_MS, 0.1 * ageMs));
}

export interface CohortCandidate {
  id: string;
  accountId: string;
  platform: string;
  kind: string;
  metric: string;
  trust: "API_VERIFIED" | "SELF_REPORTED";
  publishedAt: Date;
  points: CountPoint[];
}

function nearestAtAge(points: CountPoint[], publishedAt: Date, ageMs: number, knowledgeCutoffAt: Date): CountPoint | undefined {
  const target = publishedAt.getTime() + ageMs;
  const tolerance = ageToleranceMs(ageMs);
  return visiblePoints(points, new Date(target + tolerance), knowledgeCutoffAt)
    .filter((point) => Math.abs(point.observedAt.getTime() - target) <= tolerance)
    .sort((left, right) => Math.abs(left.observedAt.getTime() - target) - Math.abs(right.observedAt.getTime() - target) || left.observedAt.getTime() - right.observedAt.getTime())[0];
}

function decreased(points: CountPoint[], chosen: CountPoint, knowledgeCutoffAt: Date): boolean {
  const prior = visiblePoints(points, chosen.observedAt, knowledgeCutoffAt).filter((point) => point.observedAt.getTime() < chosen.observedAt.getTime());
  const previous = prior.at(-1);
  return previous?.value != null && chosen.value != null && chosen.value < previous.value;
}

function compatibleReferences(current: CohortCandidate, references: CohortCandidate[]): CohortCandidate[] {
  return references
    .filter((post) => post.id !== current.id && post.accountId === current.accountId && post.platform === current.platform && post.kind === current.kind && post.metric === current.metric && post.trust === current.trust && post.publishedAt < current.publishedAt)
    .sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime())
    .slice(0, COHORT_LOOKBACK);
}

export function selectCohort(current: CohortCandidate, references: CohortCandidate[], asOf: Date, knowledgeCutoffAt: Date): { status: FactStatus; sample: number[]; candidateCount: number; excluded: number; referenceAgeMs: number } {
  const ageMs = asOf.getTime() - current.publishedAt.getTime();
  const earlier = compatibleReferences(current, references);
  const sample: number[] = [];
  let excluded = 0;
  for (const post of earlier) {
    if (sample.length >= COHORT_LIMIT) break;
    const chosen = nearestAtAge(post.points, post.publishedAt, ageMs, knowledgeCutoffAt);
    if (!chosen || chosen.value === null || decreased(post.points, chosen, knowledgeCutoffAt)) excluded += 1;
    else sample.push(chosen.value);
  }
  return { status: sample.length < MIN_COHORT ? "BASELINE_INSUFFICIENT" : "AVAILABLE", sample, candidateCount: earlier.length, excluded, referenceAgeMs: ageMs };
}

export function selectVelocityCohort(current: CohortCandidate, references: CohortCandidate[], asOf: Date, knowledgeCutoffAt: Date): { status: FactStatus; sample: number[]; excluded: number } {
  const currentPoints = visiblePoints(current.points, asOf, knowledgeCutoffAt);
  const currentRate = netVelocity(currentPoints);
  if (currentRate.status !== "AVAILABLE" || currentRate.startId === null || currentRate.endId === null) return { status: "UNAVAILABLE", sample: [], excluded: 0 };
  const start = currentPoints.find((point) => point.id === currentRate.startId);
  const end = currentPoints.find((point) => point.id === currentRate.endId);
  if (!start || !end) return { status: "UNAVAILABLE", sample: [], excluded: 0 };
  const startAge = start.observedAt.getTime() - current.publishedAt.getTime();
  const endAge = end.observedAt.getTime() - current.publishedAt.getTime();
  const duration = end.observedAt.getTime() - start.observedAt.getTime();
  const sample: number[] = [];
  let excluded = 0;
  for (const post of compatibleReferences(current, references)) {
    if (sample.length >= COHORT_LIMIT) break;
    const first = nearestAtAge(post.points, post.publishedAt, startAge, knowledgeCutoffAt);
    const second = nearestAtAge(post.points, post.publishedAt, endAge, knowledgeCutoffAt);
    if (!first || !second || first.value === null || second.value === null || second.observedAt <= first.observedAt) {
      excluded += 1;
      continue;
    }
    const historical = second.observedAt.getTime() - first.observedAt.getTime();
    if (Math.abs(historical - duration) / duration > 0.2 || second.value < first.value) excluded += 1;
    else sample.push((second.value - first.value) / (historical / HOUR_MS));
  }
  return { status: sample.length < MIN_COHORT ? "BASELINE_INSUFFICIENT" : "AVAILABLE", sample, excluded };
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
