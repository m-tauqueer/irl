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

export const X_READ_ADAPTER = {
  platform: "x" as const,
  autoRecharge: false,
  permissions: ["tweet.read", "users.read"],
  collect(): never {
    throw new Error("live X collection is not authorized");
  },
};
