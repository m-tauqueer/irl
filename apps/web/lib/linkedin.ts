/** LinkedIn wording and address reading. An address is what a member typed: it never proves who owns the page. */
export type LinkedInKind = "PROFILE" | "PAGE" | "UNSTATED";
const ADDRESS = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/(in|company)\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i;
const read = (handle: string | null) => ADDRESS.exec(handle?.trim() ?? "");

export function linkedInKind(handle: string | null): LinkedInKind {
  const kind = read(handle)?.[1]?.toLowerCase();
  return kind === "in" ? "PROFILE" : kind === "company" ? "PAGE" : "UNSTATED";
}

/** Short form of a recognized address, or null when the handle is anything else. */
export function linkedInAddress(handle: string | null): string | null {
  const found = read(handle);
  return found ? `linkedin.com/${found[1]!.toLowerCase()}/${found[2]}` : null;
}

const KIND: Record<LinkedInKind, string> = { PROFILE: "personal profile, going by the address entered", PAGE: "company page, going by the address entered", UNSTATED: "type not stated" };
export const linkedInKindText = (handle: string | null): string => KIND[linkedInKind(handle)];

const PROFILE = "LinkedIn does not open finding a personal profile's posts to apps like this one.";
const PAGE = "Collecting from a company page needs LinkedIn's approval, which this app does not have.";
export function linkedInCollectionText(handle: string | null): string {
  const kind = linkedInKind(handle);
  return `Automatic collection is unavailable. ${kind === "PROFILE" ? PROFILE : kind === "PAGE" ? PAGE : `${PROFILE} ${PAGE}`} Add posts and counts by hand, or import them.`;
}

export const LINKEDIN_HANDLE_HINT = "For LinkedIn, enter a linkedin.com/in/… or linkedin.com/company/… address to state the type. It is not checked.";
export const LINKEDIN_METRIC_HELP = [
  "LinkedIn and X define impressions, reach and engagement differently. Do not compare or add their numbers.",
  "Impressions count times shown, so one person can count more than once. Reach counts people, and is not stored here.",
  "The engagement rate here is likes, replies and reposts ÷ impressions, for X only. No rate is calculated for LinkedIn. A rate copied from LinkedIn may use another denominator.",
] as const;
