/** Response shapes used by the screens. Counts are exact decimal strings; null always comes with a reason. */
import { POST_METRICS, isOptionalMetric, metricsFor, type PostMetric } from "@ca/contracts/post-metrics";

/** The shared list; its first five are the original ones, in order. */
export const METRICS = POST_METRICS;
export type Metric = PostMetric;
/** The metrics worth showing for one post: those of its platform, and the optional ones once somebody recorded them. */
export const shownMetrics = (platform: string, items: Array<{ metrics: Record<Metric, Reading> }>): Metric[] => metricsFor(platform).filter((name) =>
  (name !== "core_engagements" || platform === "x") && (!isOptionalMetric(name) || items.some(({ metrics }) => metrics[name].value !== null || metrics[name].display !== null)));
export interface Reading { value: string | null; reason: string | null; display: string | null }
interface Range { min: string | null; max: string | null }
export interface LifetimeMetric { metric: Metric; reason: string | null; total: string | null; postsWithValue: number; postsMissing: number; missingReasons: Record<string, number>; observedRange: Range; postsUsingOlderReading: number }
export interface WindowMetric { metric: Metric; reason: string | null; netChange: string | null; postsWithChange: number; postsDecreased: number; postsUsingOlderReading: number; postsStartedLongBefore: number; excluded: Record<string, number>; startObservedRange: Range; endObservedRange: Range }
export interface SinceFirstMetric { metric: Metric; reason: string | null; netChange: string | null; postsWithChange: number; postsDecreased: number; postsReadBeforeRange: number; excluded: Record<string, number>; firstObservedRange: Range; lastObservedRange: Range }
export type Basis = "window" | "sinceFirst";
export interface GrowthSeries { platform: string; metric: Metric; basis: Basis; posts: number; readingTimes: number; points: Array<{ at: string; change: string }> }
/** The posts that gained most of one count, whatever their age, from the same readings as the figures above them. */
export interface TopGrowth { platform: string; metric: Metric; items: Array<PostName & { publishedAt: string | null; basis: Basis; change: string; value: string; startObservedAt: string; endObservedAt: string; startedLongBefore: boolean }> }
export interface Compared { current: { value: string | null; coverage: number }; previous: { value: string | null; coverage: number }; status: string; changePercent: number | null }
export interface FollowerChange {
  status: string; reason: string | null; net: string | null; elapsedHours: number | null; velocityPerHour: number | null; growthPercent: number | null;
  start: { observedAt: string; value: string } | null; end: { observedAt: string; value: string } | null; coverage: { observations: number; exactInstants: number };
}
export interface Overview {
  window: { from: string; to: string }; knowledgeCutoffAt: string; selection: { accounts: Array<{ accountId: string; platform: string }> };
  lifetime: Array<{ platform: string; posts: number; metrics: LifetimeMetric[]; weightedEngagementRate: { reason: string | null; numerator: string | null; denominatorValue: string | null; percent: number | null; postsIncluded: number; postsExcluded: number; postsUsingOlderReading: number; excluded: Record<string, number> } }>;
  windowChange: Array<{ platform: string; posts: number; metrics: WindowMetric[] }>;
  growthSinceFirst: Array<{ platform: string; posts: number; metrics: SinceFirstMetric[] }>;
  growthSeries: GrowthSeries | null;
  topGrowth: TopGrowth | null;
  previousPeriod: { window: { from: string; to: string }; totals: Array<{ platform: string; posts: { current: number; previous: number }; metrics: Array<Compared & { metric: Metric }> }>; followers: Array<Compared & { accountId: string }> };
  tracked: { posts: number; postsWithReading: number };
  audience: Array<FollowerChange & { accountId: string; displayHandle: string | null }>;
}
export interface PostName { postId: string; accountId: string; externalPostId: string | null; manualKey: string | null; text?: string | null }
export interface PostFact extends PostName {
  platform: string; publishedAt: string; url: string | null; olderReadings: Partial<Record<Metric, string>>;
  engagementRate: { percent: number | null; reason: string | null; observedAt: string | null };
  growthSinceFirst: Record<Metric, { change: string | null; reason: string | null; firstObservedAt: string | null; lastObservedAt: string | null }>;
  latestObservation: { observedAt: string; source: { trust: string; sourceKind: string } } | null; metrics: Record<Metric, Reading>;
}
export interface PostPage { items: PostFact[]; undated: { total: number; items: PostName[] }; nextCursor: string | null }
export interface FollowerPage extends FollowerChange {
  observations: { items: Array<{ snapshotId: string; gapBefore: boolean; observedAt: string; value: string | null; availability: string; quality: string; display: string | null; source: { trust: string; sourceVersion: string } }>; nextCursor: string | null };
}
export interface Cohort {
  status: string; reason: string | null; current: { value: string | number; ageHours: number | null; intervalHours: number | null } | null; toleranceSeconds: number | null;
  candidateCount: number; examined: number; excluded: Record<string, number>; cohortSize: number; baseline: string | number | null; relativeMultiplier: number | null; relativeChangePercent: number | null; percentile: number | null;
  references: Array<{ postId: string; value: string | number; ageDifferenceSeconds: number }>;
}
export interface MetricFacts {
  dataState: string; value: string | null; reason: string | null; observedAt: string | null; latestObservation: { observedAt: string; availability: string; display: string | null } | null;
  velocity: { status: string; reason: string | null; perHour: number | null; intervalHours: number | null }; acceleration: { status: string; reason: string | null; perHourSquared: number | null; spanHours: number | null }; cohort: Cohort; velocityCohort: Cohort;
}
export interface PostAnalytics {
  post: { accountId: string; platform: string; postKind: string; publishedAt: string | null }; metrics: Record<Metric, MetricFacts>;
  engagement: { reason: string | null; numerator: string | null; denominatorValue: string | null; percent: number | null; observedAt: string | null; usesOlderReading: boolean };
}
export interface Observation {
  snapshotId: string; observedAt: string; collectedAt: string; segment: string; gapBefore: boolean; source: { trust: string; sourceKind: string }; metrics: Record<Metric, Reading>;
  correction: { correctedAt: string; replaced: Record<Metric, Reading> } | null;
}
export interface PostObservations { post: { accountId: string; platform: string; publishedAt: string | null; externalPostId: string | null; manualKey: string | null }; total: number; omittedOlder: number; items: Observation[] }

/** What a correction replaced, or null when this metric did not change. */
export function replacedText(now: Reading, before: Reading | undefined, format: (value: string) => string): string | null {
  if (!before || (before.value === now.value && before.display === now.display)) return null;
  return before.value !== null ? format(before.value) : before.display ? `about ${before.display}` : "missing";
}

const snippet = (text: string): string => text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text;
export const postName = (post: { externalPostId: string | null; manualKey: string | null; postId?: string; text?: string | null }): string => post.manualKey ?? (post.text?.trim() ? snippet(post.text.trim().replace(/\s+/g, " ")) : null) ?? (post.externalPostId ? `Post ${post.externalPostId}` : `Post ${post.postId?.slice(0, 8) ?? ""}`);
export const SOURCE_LABEL: Record<string, string> = { OFFICIAL_API: "Collected", MANUAL: "Entered by hand", IMPORT: "Imported" };
