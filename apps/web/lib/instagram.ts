import { METRIC_LABEL } from "./format.ts";

/** Counts this app can store for an Instagram post. Entry, import and analytics do not carry views, reach and the rest yet. */
export const INSTAGRAM_ENTRY = ["likes", "replies", "reposts"] as const;
export const ENTRY = ["likes", "replies", "reposts", "impressions"] as const;
const LABEL: Record<string, Record<string, string>> = { instagram: { replies: "Comments", impressions: "Impressions (not used)" }, linkedin: { replies: "Comments" } };

export function metricLabel(platform: string | undefined, metric: string): string {
  return LABEL[platform ?? ""]?.[metric] ?? METRIC_LABEL[metric] ?? metric;
}

/** Instagram's own numbers, and how each one may be read. */
export const INSTAGRAM_METRIC_HELP: ReadonlyArray<{ label: string; help: string; stored: boolean }> = [
  { label: "Likes", help: "Likes shown on the post.", stored: true },
  { label: "Comments", help: "Comments shown on the post. CSV files hold them in the replies column.", stored: true },
  { label: "Reposts", help: "Reposts only. Do not enter shares here.", stored: true },
  { label: "Views", help: "Not the same as X impressions, so the two are never added or compared. Cannot be entered yet.", stored: false },
  { label: "Reach (estimated)", help: "Unique accounts, estimated by Meta. The same person can be in several posts, so posts do not add up. Cannot be entered yet.", stored: false },
  { label: "Viewers (estimated)", help: "Unique accounts, estimated by Meta. Posts do not add up. Cannot be entered yet.", stored: false },
];

export const INSTAGRAM_UNSUPPORTED: readonly string[] = [
  "Automatic collection: counts are entered or imported by hand.",
  "History before the first observation: it is not filled in.",
  "Audience demographics.",
  "Stories: Instagram makes them available for 24 hours only, and they are not tracked here.",
];
