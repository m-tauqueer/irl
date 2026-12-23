import { metricLabel } from "./instagram.ts";
import { formatUtc, formatUtcDay } from "./format.ts";
import { PLATFORM_LABEL } from "./health.ts";

/** What the API says about a refused entry. `reason` names the rule; the rest are its facts. */
export interface Refusal { code?: string; reason?: string; metric?: string; platform?: string; earliest?: string; publishedAt?: string; earliestReadingAt?: string; name?: string; handle?: string; limit?: number; reading?: { snapshotId: string; observedAt: string } }

const COUNT_HELP = "Use a whole number such as 1204 or 1,204, or a rounded one such as 1.2K.";
const REASONS: Record<string, (refusal: Refusal, platform?: string) => string> = {
  INVALID_COUNT: ({ metric }, platform) => `${metric ? `${metricLabel(platform, metric)} is not clear. ` : ""}${COUNT_HELP}`,
  UNSUPPORTED_COUNT: ({ metric }, platform) => `This platform has no ${metric ? metricLabel(platform, metric).toLowerCase() : "such count"}.`,
  NO_COUNTS: () => "Enter at least one count.",
  INVALID_TIME: () => "Give a full date and time.",
  FUTURE_READING: () => "The reading time is in the future. Use the time you saw the counts.",
  FUTURE_PUBLICATION: () => "The publish time is in the future. Add the post once it is out.",
  BEFORE_PLATFORM: ({ platform, earliest }) => `${PLATFORM_LABEL[platform ?? ""] ?? "The platform"} opened on ${earliest ? formatUtcDay(earliest) : "a later date"}, so the publish time cannot be earlier. Check the year.`,
  BEFORE_PUBLICATION: ({ publishedAt }) => `The reading time is before the post was published${publishedAt ? ` (${formatUtc(publishedAt)})` : ""}.`,
  AFTER_A_READING: ({ earliestReadingAt }) => `The publish time cannot be after a stored reading. The first one is from ${earliestReadingAt ? formatUtc(earliestReadingAt) : "earlier"}. Withdraw it first if it is wrong.`,
  READING_EXISTS: ({ reading }) => `There is already a reading for ${reading ? formatUtc(reading.observedAt) : "this time"}. Nothing was stored.`,
  ALREADY_REVISED: () => "This reading was corrected or withdrawn in the meantime. Reload to see it.",
  NOT_SELF_REPORTED: () => "Only readings entered or imported by hand can be changed.",
  NAME_TAKEN: ({ name }) => `This account already has a post called “${name ?? "this"}”. Give yours another name.`,
  NAME_MISSING: () => "Give the post a name.",
  NAME_TOO_LONG: ({ limit }) => `The name is too long. Use at most ${limit ?? 120} characters.`,
  TEXT_TOO_LONG: ({ limit }) => `The text is too long. Use at most ${limit ?? 4000} characters.`,
  POST_MISSING: () => "Give a link to the post, or its text.",
  INVALID_LINK: () => "That link cannot be used. Copy the full address of the post.",
  NOT_BY_HAND: () => "This post comes from the platform, so it cannot be changed here.",
  WRONG_PLATFORM: () => "That address belongs to another site. Choose the matching platform.",
  NOT_A_PROFILE: () => "That is not the address of a profile. Use the profile page or the handle.",
  LIKELY_DUPLICATE: ({ handle }) => `This scope already has an account called ${handle ?? "this"} on this platform.`,
  NAME_FROM_PLATFORM: () => "This account was verified, so its name comes from the platform.",
  NOT_FOUND: () => "The post was removed or belongs to another account.",
  CONFLICT: () => "This entry was already used for other values. Reload and try again.",
};

/** Plain words for a refused entry, or null when only the general code is known. */
export function refusalText(refusal: Refusal, platform?: string): string | null {
  return refusal.reason ? REASONS[refusal.reason]?.(refusal, platform) ?? null : null;
}

/** The forms a count may have, for the browser's own check. The server decides. */
export const COUNT_PATTERN = "\\s*(0|[1-9]\\d{0,18}|[1-9]\\d{0,2}(,\\d{3})+|\\d{1,6}(\\.\\d{1,3})?[KMBkmb])\\s*";
export { COUNT_HELP };

const two = (value: number) => String(value).padStart(2, "0");
/** An instant as the value of a date and time field, in the reader's own zone. */
export function toLocalInput(at: Date): string {
  const seconds = at.getSeconds() ? `:${two(at.getSeconds())}` : "";
  return `${String(at.getFullYear()).padStart(4, "0")}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}${seconds}`;
}
/** A typed local time as an instant. `skipped` when the clocks jumped over it, so it had to be moved. */
export function fromLocalInput(typed: string): { iso: string; skipped: boolean } | null {
  const at = new Date(typed);
  if (!typed || Number.isNaN(at.getTime())) return null;
  return { iso: at.toISOString(), skipped: !typed.startsWith(toLocalInput(at).slice(0, 16)) };
}

export const ageText = (hours: number): string => hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : `${hours} hours`;
