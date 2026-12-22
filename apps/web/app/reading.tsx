import type { Cohort, Reading } from "../lib/analytics";
import { formatCount, formatDay, reasonText } from "../lib/format";

/** One stored value: exact, approximate text, or the reason there is none. `older` is the time of a value the newest reading did not have. */
export function Value({ reading, older }: { reading: Reading; older?: string | undefined }) {
  if (reading.value !== null) return <span className="num">{formatCount(reading.value)}{older && <span className="reason">read {formatDay(older)}{reading.display ? `; now about ${reading.display}` : ""}</span>}</span>;
  if (reading.display) return <span>About {reading.display}<span className="reason">approximate</span></span>;
  return <span className="muted">No value<span className="reason">{reasonText(reading.reason)}</span></span>;
}

export function compareWords(cohort: Cohort): { short: string; why: string } {
  if (cohort.relativeMultiplier !== null) return { short: `${formatCount(cohort.relativeMultiplier.toFixed(2))}× typical`, why: `against ${cohort.cohortSize} earlier posts` };
  if (cohort.status === "BASELINE_INSUFFICIENT") return { short: "Not enough history", why: `${cohort.cohortSize} of 10 earlier posts` };
  if (cohort.status === "BASELINE_ZERO") return { short: "No comparison", why: "the typical value is 0" };
  return { short: "No comparison", why: reasonText(cohort.reason) };
}
