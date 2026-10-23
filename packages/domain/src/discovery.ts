export interface DiscoveredPost {
  externalPostId: string;
  publishedAt: string | null;
  kind: "post" | "reply" | "repost";
}

export function discoverEligiblePage(input: {
  posts: DiscoveredPost[];
  cutoff: string;
  cursor: string | null;
  pageSize: number;
  pageComplete: boolean;
}): { posts: DiscoveredPost[]; nextCursor: string | null; advanced: boolean } {
  if (!input.pageComplete) return { posts: [], nextCursor: input.cursor, advanced: false };
  const eligible = input.posts
    .filter((post) => post.kind === "post" && post.publishedAt !== null && post.publishedAt >= input.cutoff)
    .sort((left, right) => left.publishedAt!.localeCompare(right.publishedAt!) || left.externalPostId.localeCompare(right.externalPostId));
  const start = input.cursor === null ? 0 : eligible.findIndex((post) => post.externalPostId === input.cursor) + 1;
  const page = eligible.slice(Math.max(start, 0), Math.max(start, 0) + input.pageSize);
  const last = page.at(-1);
  const nextCursor = last && start + page.length < eligible.length ? last.externalPostId : last ? null : input.cursor;
  return { posts: page, nextCursor, advanced: page.length > 0 };
}

export function planPoll(input: {
  now: Date;
  cadenceMs: number;
  maxAgeMs: number;
  posts: Array<{ id: string; publishedAt: Date }>;
  inFlight: string[];
  enabled: boolean;
  lastRunAt: Date | null;
}): { due: boolean; postIds: string[]; nextRunAt: Date } {
  const nextRunAt = new Date((input.lastRunAt ?? input.now).getTime() + input.cadenceMs);
  if (!input.enabled || (input.lastRunAt && input.now.getTime() - input.lastRunAt.getTime() < input.cadenceMs)) {
    return { due: false, postIds: [], nextRunAt };
  }
  const flying = new Set(input.inFlight);
  const postIds = input.posts
    .filter((post) => !flying.has(post.id) && input.now.getTime() - post.publishedAt.getTime() <= input.maxAgeMs)
    .sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime())
    .map((post) => post.id);
  return { due: true, postIds, nextRunAt: new Date(input.now.getTime() + input.cadenceMs) };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Target polling frequencies (TRD §9). They are configurable targets, not delivery guarantees or free reads.
 * Posts older than maxPostAgeMs are not polled at all; discovery and follower counts have their own cadence.
 */
export interface PollingPolicy {
  postCadence: Array<{ maxAgeMs: number; everyMs: number }>;
  oldPostEveryMs: number;
  maxPostAgeMs: number;
  discoveryEveryMs: number;
  accountMetricsEveryMs: number;
  maxPostsPerRun: number;
  maxAccountsPerTick: number;
  /** Retry delay for an account whose collection is already in flight. */
  busyRetryMs: number;
}

export const DEFAULT_POLLING_POLICY: PollingPolicy = Object.freeze({
  postCadence: [
    { maxAgeMs: DAY, everyMs: HOUR },
    { maxAgeMs: 7 * DAY, everyMs: 4 * HOUR },
    { maxAgeMs: 30 * DAY, everyMs: DAY },
  ],
  oldPostEveryMs: 7 * DAY,
  maxPostAgeMs: 90 * DAY,
  discoveryEveryMs: 4 * HOUR,
  accountMetricsEveryMs: DAY,
  maxPostsPerRun: 100,
  maxAccountsPerTick: 50,
  busyRetryMs: 15 * 60 * 1000,
});

/** The target cadence for a post of this age, or null when it is past the polling bound or has no known publication time. */
export function postCadenceMs(policy: PollingPolicy, input: { publishedAt: Date | null; now: Date }): number | null {
  if (!input.publishedAt) return null;
  const age = input.now.getTime() - input.publishedAt.getTime();
  if (age < 0 || age > policy.maxPostAgeMs) return null;
  return policy.postCadence.find((band) => age <= band.maxAgeMs)?.everyMs ?? policy.oldPostEveryMs;
}

/**
 * Posts due for collection: younger posts first, bounded per run. A post is due when it has no successful
 * observation yet or its last one is older than its age band's cadence.
 */
export function duePosts<T extends { id: string; publishedAt: Date | null; lastObservedAt: Date | null }>(policy: PollingPolicy, input: { now: Date; posts: T[]; limit?: number }): T[] {
  return input.posts
    .filter((post) => {
      const cadence = postCadenceMs(policy, { publishedAt: post.publishedAt, now: input.now });
      return cadence !== null && (!post.lastObservedAt || input.now.getTime() - post.lastObservedAt.getTime() >= cadence);
    })
    .sort((left, right) => right.publishedAt!.getTime() - left.publishedAt!.getTime() || left.id.localeCompare(right.id))
    .slice(0, input.limit ?? policy.maxPostsPerRun);
}

/** The cadence at which a purpose is planned for an account. Post metrics are re-checked at the shortest band. */
export function purposeCadenceMs(policy: PollingPolicy, purpose: "DISCOVERY" | "POST_METRICS" | "ACCOUNT_METRICS"): number {
  if (purpose === "DISCOVERY") return policy.discoveryEveryMs;
  if (purpose === "ACCOUNT_METRICS") return policy.accountMetricsEveryMs;
  return Math.min(...policy.postCadence.map((band) => band.everyMs), policy.oldPostEveryMs);
}

export const X_READ_ADAPTER = {
  platform: "x" as const,
  autoRecharge: false,
  permissions: ["tweet.read", "users.read"],
  collect(): never {
    throw new Error("live X collection is not authorized");
  },
};
