/** Platforms whose stored reply count is a count of comments (decision 0022, docs/METRICS.md). */
const COMMENT_PLATFORMS: ReadonlySet<string> = new Set(["instagram", "linkedin"]);
export const callsRepliesComments = (platform: string | undefined): boolean => platform !== undefined && COMMENT_PLATFORMS.has(platform);

/** What a person calls a stored measure on this platform. */
export function measureWord(metric: string, platform: string | undefined): string {
  if (metric === "replies" && callsRepliesComments(platform)) return "comments";
  return metric === "core_engagements" ? "core engagements" : metric;
}

/** Not a stored status: a count exists, but no speed could be measured. */
export const NO_PACE = "NO_PACE";
const FIXED: Record<string, string> = {
  NOT_RETURNED: "the latest reading holds no value",
  NO_OBSERVATION: "no reading was recorded",
  NO_EXACT_OBSERVATION: "no exact reading was recorded",
  APPROXIMATE: "the latest value is approximate",
  INVALID: "the latest value is invalid",
  PERMISSION_DENIED: "the source denied permission",
  WINDOW_EXPIRED: "the source no longer provides it",
  FETCH_ERROR: "the reading failed",
  UNSUPPORTED: "the source does not support it",
  DEFINITION_UNAVAILABLE: "there is no definition for this platform",
  ZERO_DENOMINATOR: "impressions were zero",
  // Many earlier posts can exist without a reading at the same age: only the comparable ones are few.
  BASELINE_INSUFFICIENT: "there are too few comparable earlier posts",
  BASELINE_ZERO: "the median of the compared posts is zero",
  UNAVAILABLE: "no baseline is available",
  // Only the newest reading of each post is looked at.
  NO_POST_HAS_AN_EXACT_VALUE: "no post has an exact value in its latest reading",
  NO_POST_HAS_A_COMPARABLE_START_AND_END: "no post has a comparable start and end count",
  // Every count can exist while impressions are zero.
  NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS: "no post has all the exact counts it needs with impressions above zero",
  // Posts without a publication time belong to no period.
  NO_POSTS_IN_SELECTION: "no post is known to be published in the period",
  NO_POSTS_OBSERVED_IN_WINDOW: "no post has a reading in the period",
  NO_START_OBSERVATION: "there is no reading at the start",
  FEWER_THAN_TWO_EXACT_OBSERVATIONS: "there are too few exact readings",
  FEWER_THAN_TWO_COMPATIBLE_INSTANTS: "there are too few comparable readings",
  FEWER_THAN_THREE_COMPATIBLE_OBSERVATIONS: "there are too few comparable readings",
  NO_COMPATIBLE_EARLIER_OBSERVATION: "there is no comparable earlier reading",
  INCOMPATIBLE_SOURCE: "the source changed between readings",
  [NO_PACE]: "there is no comparable earlier reading",
};
/** Readings of followers outside the period may exist, so these reasons speak of the period only. */
const FOLLOWERS: Record<string, string> = {
  NO_OBSERVATION: "no follower count was recorded within the period",
  NO_EXACT_OBSERVATION: "no exact follower count was recorded within the period",
  FEWER_THAN_TWO_COMPATIBLE_INSTANTS: "there are too few comparable follower counts within the period",
};
/**
 * The engine's reason for a gap, true for every way the status can arise, in words the claim rules accept after
 * "because". A code that is not listed still gets a true, general reason.
 */
export function gapReason(gap: { status: string; metric: string }, platform: string | undefined): string {
  const own = gap.metric.endsWith("followers") ? FOLLOWERS[gap.status] : undefined;
  if (own ?? FIXED[gap.status]) return own ?? FIXED[gap.status]!;
  const part = /^(?:COMPONENT_(LIKES|REPLIES|REPOSTS)|DENOMINATOR)_/.exec(gap.status);
  if (!part) return "the data needed is not available";
  return `the latest reading has no exact ${measureWord(part[1]?.toLowerCase() ?? "impressions", platform)} count`;
}
