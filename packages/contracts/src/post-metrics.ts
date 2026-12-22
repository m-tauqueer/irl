/**
 * The one list of counts a post can have, and where each belongs (METRICS.md sections 2 to 4, decision 0025). Entry,
 * import, storage, analytics, reports and screens read it. A name here is also the column of `post_snapshots` and the
 * key in its metadata. Views, reach and impressions are three different counts: none is ever read as another.
 */
interface CounterRule {
  /** Platforms whose posts have this count. */
  platforms: readonly string[];
  /** False when it counts unique people, so posts must never be added up. */
  additive: boolean;
  /** Not every post has it recorded. It is reported once a value exists, and its absence is not a gap to explain. */
  optional: boolean;
}
const EVERYWHERE = ["x", "linkedin", "instagram", "reddit"] as const;
const rule = (platforms: readonly string[], more: Partial<Omit<CounterRule, "platforms">> = {}): CounterRule => ({ platforms, additive: true, optional: false, ...more });

export const POST_COUNTERS = ["impressions", "likes", "replies", "reposts", "views", "reach", "shares", "saves", "quotes", "bookmarks"] as const;
export type PostCounter = (typeof POST_COUNTERS)[number];
export const POST_COUNTER_RULES: Readonly<Record<PostCounter, CounterRule>> = Object.freeze({
  impressions: rule(["x", "linkedin", "reddit"]),
  likes: rule(EVERYWHERE),
  /** Comments on Instagram and LinkedIn (decision 0022, item 11). */
  replies: rule(EVERYWHERE),
  reposts: rule(EVERYWHERE),
  views: rule(["instagram"]),
  reach: rule(["instagram"], { additive: false, optional: true }),
  shares: rule(["instagram"], { optional: true }),
  saves: rule(["instagram"], { optional: true }),
  quotes: rule(["x"], { optional: true }),
  bookmarks: rule(["x"], { optional: true }),
});

/** Counters plus the one calculated count. The first five keep their order: screens and saved evidence rely on it. */
export const POST_METRICS = ["impressions", "likes", "replies", "reposts", "core_engagements", "views", "reach", "shares", "saves", "quotes", "bookmarks"] as const;
export type PostMetric = (typeof POST_METRICS)[number];

export const isPostCounter = (name: string): name is PostCounter => Object.hasOwn(POST_COUNTER_RULES, name);
/** Core engagement is a calculation, not a count a platform has or lacks; it is defined for X only (METRICS.md section 4). */
export const supportsMetric = (platform: string, metric: PostMetric): boolean => metric === "core_engagements" || POST_COUNTER_RULES[metric].platforms.includes(platform);
export const isOptionalMetric = (metric: PostMetric): boolean => metric !== "core_engagements" && POST_COUNTER_RULES[metric].optional;
export const isAdditiveMetric = (metric: PostMetric): boolean => metric === "core_engagements" || POST_COUNTER_RULES[metric].additive;

/** What a person can enter for a post of this platform. */
export const countersFor = (platform: string): PostCounter[] => POST_COUNTERS.filter((name) => supportsMetric(platform, name));
/** Every metric with a meaning on this platform, in reporting order. */
export const metricsFor = (platform: string): PostMetric[] => POST_METRICS.filter((metric) => supportsMetric(platform, metric));
/** The metrics that may be added up across posts. Reach is left out: the same person can be in several posts. */
export const summableMetrics = (platform: string): PostMetric[] => metricsFor(platform).filter(isAdditiveMetric);
