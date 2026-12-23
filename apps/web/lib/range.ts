export const PRESETS = [7, 30, 90, 365] as const;
const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
type Params = Record<string, string | string[] | undefined>;

export interface Selection {
  /** The chosen preset in days, or "custom". */
  range: string;
  from: string;
  to: string;
  /** Data learned after this instant is left out, so every request behind one page agrees. */
  cutoff: string;
  accountId: string | null;
  fromDate: string;
  toDate: string;
  problem: string | null;
  /** What the reader chose, also when it could not be used: the date fields stay open to be corrected. */
  chosen: string;
}

const one = (params: Params, name: string): string | undefined => { const value = params[name]; return typeof value === "string" && value !== "" ? value : undefined; };
const validDate = (value: string | undefined): value is string => value !== undefined && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/** The account and range filters from the address. An unusable range falls back to the default and says so. */
export function selectionFrom(params: Params, now: Date, defaultDays = 30): Selection {
  const pinned = one(params, "pin");
  const pin = pinned && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(pinned) && Date.parse(pinned) <= now.getTime() ? new Date(pinned) : now;
  const accountId = one(params, "accountId") ?? null;
  const preset = (days: number, problem: string | null = null): Selection => {
    const from = new Date(pin.getTime() - days * DAY).toISOString();
    return { range: String(days), from, to: pin.toISOString(), cutoff: pin.toISOString(), accountId, fromDate: from.slice(0, 10), toDate: pin.toISOString().slice(0, 10), problem, chosen: one(params, "range") === "custom" ? "custom" : String(days) };
  };
  const range = one(params, "range");
  if (range !== "custom") return range === undefined || PRESETS.some((days) => String(days) === range) ? preset(range === undefined ? defaultDays : Number(range)) : preset(defaultDays, "That range is not available. Showing the default range.");
  const fromDate = one(params, "from"), toDate = one(params, "to");
  if (!validDate(fromDate) || !validDate(toDate)) return preset(defaultDays, "Give a start and an end date. Showing the default range.");
  const from = new Date(`${fromDate}T00:00:00.000Z`);
  // The end date is included in full, up to the present.
  const to = new Date(Math.min(Date.parse(`${toDate}T00:00:00.000Z`) + DAY - 1, pin.getTime()));
  if (from.getTime() >= to.getTime()) return preset(defaultDays, "The start must be before the end, and not in the future. Showing the default range.");
  if (to.getTime() - from.getTime() > 366 * DAY) return preset(defaultDays, "A range covers at most 366 days. Showing the default range.");
  if (from.getTime() < Date.UTC(2000, 0, 1)) return preset(defaultDays, "Dates start in 2000. Showing the default range.");
  return { range: "custom", from: from.toISOString(), to: to.toISOString(), cutoff: pin.toISOString(), accountId, fromDate, toDate, problem: null, chosen: "custom" };
}

/** "7 days", for "the previous 7 days". The API compares with the period of equal length just before this one. */
export function lengthWords(selection: Selection): string {
  const days = Math.max(1, Math.round((Date.parse(selection.to) - Date.parse(selection.from)) / DAY));
  return days === 1 ? "day" : `${days} days`;
}

export function apiQuery(selection: Selection, extra: Record<string, string | null> = {}): string {
  const query = new URLSearchParams({ from: selection.from, to: selection.to, knowledgeCutoffAt: selection.cutoff });
  if (selection.accountId) query.set("accountId", selection.accountId);
  for (const [name, value] of Object.entries(extra)) if (value) query.set(name, value);
  return query.toString();
}

/** A link that keeps the filters. `pin` holds the read time still while paging. */
export function pageQuery(selection: Selection, extra: Record<string, string | null> = {}, pinned = false): string {
  const query = new URLSearchParams({ range: selection.range });
  if (selection.range === "custom") { query.set("from", selection.fromDate); query.set("to", selection.toDate); }
  if (selection.accountId) query.set("accountId", selection.accountId);
  if (pinned) query.set("pin", selection.cutoff);
  for (const [name, value] of Object.entries(extra)) if (value) query.set(name, value);
  return query.toString();
}
