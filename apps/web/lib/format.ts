const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (value: number) => String(value).padStart(2, "0");

/** Every screen shows UTC, so two people read the same observation time and the server and browser agree. */
export function formatUtc(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const seconds = at.getUTCSeconds() ? `:${pad(at.getUTCSeconds())}` : "";
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}${seconds} UTC`;
}

export function formatUtcDay(iso: string): string {
  const at = new Date(iso);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** Digit grouping on the exact decimal string; a count above 2^53 is never passed through a float. */
export function formatCount(value: string | number): string {
  const text = String(value);
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(text);
  if (!match) return text;
  return `${match[1] ? "−" : ""}${match[2]!.replace(/\B(?=(\d{3})+$)/g, ",")}${match[3] ?? ""}`;
}

/** "1 post", "1,204 posts". */
export const counted = (value: number, noun: string): string => `${formatCount(value)} ${noun}${value === 1 ? "" : "s"}`;
export function formatSigned(value: string | number): string {
  const text = String(value);
  return /^-|^0(\.0+)?$/.test(text) ? formatCount(text) : `+${formatCount(text)}`;
}

/** Rounds a rate for display only; the API value is kept in the exact table. */
export function formatRate(value: number): string {
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 1 ? 1 : 2;
  const rounded = value.toFixed(digits);
  // A small non-zero rate must not read as zero.
  return value !== 0 && Number(rounded) === 0 ? `${value < 0 ? "−" : ""}<0.01` : formatCount(rounded.replace(/\.0+$/, ""));
}

export function formatHours(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${Number(hours.toFixed(1))} h`;
  return `${Number((hours / 24).toFixed(1))} days`;
}

/** Elapsed time since an instant, relative to the moment the data was read. */
export function formatAgo(iso: string, now: string | number | Date): string {
  const hours = (new Date(now).getTime() - new Date(iso).getTime()) / 3_600_000;
  return hours < 1 / 60 ? "just now" : `${formatHours(hours)} ago`;
}

export const METRIC_LABEL: Record<string, string> = {
  impressions: "Impressions", likes: "Likes", replies: "Replies", reposts: "Reposts", core_engagements: "Core engagements", followers: "Followers",
  views: "Views", reach: "Reach", shares: "Shares", saves: "Saves", quotes: "Quotes", bookmarks: "Bookmarks",
};

const REASONS: Record<string, string> = {
  NO_OBSERVATION: "no observation stored",
  NOT_RETURNED: "not provided by the source",
  PERMISSION_DENIED: "the source denied permission",
  WINDOW_EXPIRED: "the source no longer provides it at this age",
  FETCH_ERROR: "the fetch failed",
  UNSUPPORTED: "not supported by the source",
  APPROXIMATE: "only an approximate value is stored",
  INVALID: "the stored value is invalid",
  DEFINITION_UNAVAILABLE: "not defined for this platform",
  ZERO_DENOMINATOR: "impressions are 0",
  PUBLISHED_IN_WINDOW_NO_START: "published in the range, so there is no starting observation",
  NO_START_OBSERVATION: "no observation at or before the start of the range",
  INCOMPATIBLE_SOURCE: "the source changed between observations",
  NO_POSTS_IN_SELECTION: "no posts were published in this range",
  NO_POST_HAS_AN_EXACT_VALUE: "no post has an exact value",
  NO_POSTS_OBSERVED_IN_WINDOW: "no posts were observed in this range",
  NO_POST_HAS_A_COMPARABLE_START_AND_END: "no post has a comparable start and end",
  NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS: "no post has every component and positive impressions",
  FEWER_THAN_TWO_COMPATIBLE_INSTANTS: "fewer than two comparable observations",
  FEWER_THAN_TWO_EXACT_OBSERVATIONS: "fewer than two exact observations",
  FEWER_THAN_THREE_COMPATIBLE_OBSERVATIONS: "fewer than three comparable observations",
  NO_COMPATIBLE_EARLIER_OBSERVATION: "no earlier observation from the same source",
  NO_EXACT_OBSERVATION: "no exact observation",
  NO_CURRENT_INTERVAL: "a speed needs two readings of this post from the same source",
  NO_EXACT_CURRENT_OBSERVATION: "this post has no exact count to compare yet",
  CURRENT_COUNTER_DECREASE: "the count went down between this post's last two readings",
  NEGATIVE_AGE: "a reading is from before the post was published",
  NO_OBSERVATION_AT_AGE: "no observation at that age",
  COUNTER_DECREASE: "the count went down",
  INTERVAL_MISMATCH: "the interval length differs",
  PUBLISHED_AT_MISSING: "the publication time is missing",
  BASELINE_ZERO: "the typical value is 0",
  MEDIAN_IS_ZERO: "the typical value is 0",
};

/** Plain words for an API reason code. Prefixes name the component, denominator or end that failed. */
export function reasonText(code: string | null | undefined): string {
  if (!code) return "no reason was given";
  if (REASONS[code]) return REASONS[code];
  const prefixes: Array<[RegExp, (name: string) => string]> = [
    [/^COMPONENT_(LIKES|REPLIES|REPOSTS)_/, (name) => `${name.toLowerCase()}: `],
    [/^DENOMINATOR_/, () => "impressions: "],
    [/^START_/, () => "at the start: "],
    [/^END_/, () => "at the end: "],
  ];
  for (const [pattern, label] of prefixes) {
    const match = pattern.exec(code);
    if (match) return label(match[1] ?? "") + reasonText(code.slice(match[0].length));
  }
  return code.toLowerCase().replaceAll("_", " ");
}

export function reasonCounts(counts: Record<string, number>): string {
  return Object.entries(counts).filter(([, count]) => count > 0).map(([code, count]) => `${count} ${reasonText(code)}`).join("; ");
}

/** Two workspaces can share a name; the id tail keeps them apart. */
export function scopeName(scope: { scopeId: string; name: string }, scopes: Array<{ name: string }>): string {
  return scopes.filter((item) => item.name === scope.name).length > 1 ? `${scope.name} (${scope.scopeId.slice(-4)})` : scope.name;
}

export const ROLE_LABEL: Record<string, string> = { PERSONAL_OWNER: "Personal owner", OWNER: "Owner", ADMIN: "Admin", MEMBER: "Member" };
