import { ageToleranceMs } from "./analytics.js";

/** The post ages worth a reading by hand: most posts have had them, so they can be compared there. */
export const COMPARABLE_AGES_HOURS = [24, 168] as const;
const HOUR_MS = 60 * 60 * 1000;

export interface ComparableAge {
  ageHours: number;
  /** The window in which a reading counts as taken at this age (METRICS.md section 7, unchanged). */
  opensAt: Date;
  closesAt: Date;
  /** DUE: the window is open and holds no reading. MISSED: it closed without one, and nothing can fill it honestly. */
  state: "DONE" | "UPCOMING" | "DUE" | "MISSED";
}

export function comparableAges(publishedAt: Date, readings: Date[], now: Date): ComparableAge[] {
  return COMPARABLE_AGES_HOURS.map((ageHours) => {
    const tolerance = ageToleranceMs(ageHours * HOUR_MS), target = publishedAt.getTime() + ageHours * HOUR_MS;
    const opensAt = new Date(target - tolerance), closesAt = new Date(target + tolerance);
    const state = readings.some((at) => at >= opensAt && at <= closesAt) ? "DONE" : now < opensAt ? "UPCOMING" : now <= closesAt ? "DUE" : "MISSED";
    return { ageHours, opensAt, closesAt, state };
  });
}
