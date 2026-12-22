/** Platforms whose stored reply count is a count of comments (decision 0022, docs/METRICS.md). */
const COMMENT_PLATFORMS: ReadonlySet<string> = new Set(["instagram", "linkedin"]);
export const callsRepliesComments = (platform: string | undefined): boolean => platform !== undefined && COMMENT_PLATFORMS.has(platform);

const WORD: Record<string, string> = { LIKES: "likes", REPLIES: "replies", REPOSTS: "reposts" };
const FIXED: Record<string, string> = {
  NOT_RETURNED: "the latest reading has no value for it",
  NO_OBSERVATION: "no reading was recorded",
  NO_EXACT_OBSERVATION: "no exact reading was recorded",
  APPROXIMATE: "the stored value is approximate",
  INVALID: "the stored value is invalid",
  PERMISSION_DENIED: "the source denied permission",
  WINDOW_EXPIRED: "the source no longer provides it",
  FETCH_ERROR: "the reading failed",
  UNSUPPORTED: "the source does not support it",
  DEFINITION_UNAVAILABLE: "it is not defined for this platform",
  ZERO_DENOMINATOR: "impressions were zero",
  BASELINE_INSUFFICIENT: "there are too few earlier posts",
  BASELINE_ZERO: "the median of earlier posts is zero",
  UNAVAILABLE: "no baseline is available",
  NO_POST_HAS_AN_EXACT_VALUE: "no post has an exact value",
  NO_POST_HAS_A_COMPARABLE_START_AND_END: "no post has a comparable start and end count",
  NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS: "no post has every count that the rate needs",
  NO_POSTS_IN_SELECTION: "no posts were published in the period",
  NO_POSTS_OBSERVED_IN_WINDOW: "no posts were observed in the period",
  NO_START_OBSERVATION: "there is no reading at the start",
  FEWER_THAN_TWO_EXACT_OBSERVATIONS: "there are too few exact readings",
  FEWER_THAN_TWO_COMPATIBLE_INSTANTS: "there are too few comparable readings",
  FEWER_THAN_THREE_COMPATIBLE_OBSERVATIONS: "there are too few comparable readings",
  NO_COMPATIBLE_EARLIER_OBSERVATION: "there is no comparable earlier reading",
  INCOMPATIBLE_SOURCE: "the source changed between readings",
};
/**
 * The engine's reason for a gap in words that the claim rules accept after "because". The model gets it beside each
 * unavailable fact. A code that is not listed still gets a true, general reason.
 */
export function gapReason(status: string, platform: string | undefined): string {
  if (FIXED[status]) return FIXED[status];
  const part = /^(?:COMPONENT_(LIKES|REPLIES|REPOSTS)|DENOMINATOR)_/.exec(status);
  if (!part) return "the data it needs is not available";
  const word = part[1] ? (part[1] === "REPLIES" && callsRepliesComments(platform) ? "comments" : WORD[part[1]]!) : "impressions";
  return `the latest reading has no exact ${word} count`;
}
