import type { FollowerChange, FollowerPage } from "../lib/analytics";
import { formatHours, formatSigned, reasonText } from "../lib/format";
import { TimeChart } from "./time-chart";

export function FollowerChart({ items, table }: { items: FollowerPage["observations"]["items"]; table?: string }) {
  return <TimeChart name="Followers" table={table} points={items.map((item) => ({ at: item.observedAt, gapBefore: item.gapBefore, value: item.value, segment: `${item.source.trust}|${item.source.sourceVersion}`, missing: reasonText(item.availability === "PRESENT" ? item.quality : item.availability === "NOT_RETURNED" && item.source.trust === "SELF_REPORTED" ? "NOT_ENTERED" : item.availability), ...(item.display ? { approximate: item.display } : {}) }))} />;
}

export function followerWords(change: FollowerChange): string {
  return change.net === null ? `Not measurable: ${reasonText(change.reason)}` : `${formatSigned(change.net)} in ${formatHours(change.elapsedHours ?? 0)}`;
}
