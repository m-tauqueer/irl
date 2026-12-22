import { metricsFor } from "@ca/contracts/post-metrics";
import { METRICS, type Metric } from "./analytics.ts";
import { metricLabel } from "./instagram.ts";

type Params = Record<string, string | string[] | undefined>;
export interface PostView { sort: string; order: "desc" | "asc"; platform: string | null; search: string }

/** The metric a sort is about, or null for publication time and engagement rate. */
export function sortMetric(sort: string): Metric | null {
  const name = sort.startsWith("growth.") ? sort.slice("growth.".length) : sort;
  return METRICS.find((metric) => metric === name) ?? null;
}

/** Sort, platform and search from the address. Anything this list does not offer falls back to newest first. */
export function postViewFrom(params: Params, platforms: string[]): PostView {
  const text = (name: string) => { const value = params[name]; return typeof value === "string" ? value : ""; };
  const sort = text("sort"), platform = text("platform");
  return {
    sort: sort === "engagement_rate" || sortMetric(sort) ? sort : "published",
    order: text("order") === "asc" ? "asc" : "desc",
    platform: platforms.includes(platform) ? platform : null,
    search: text("q").replaceAll("\u0000", "").trim().slice(0, 200),
  };
}

/** The part of a query that differs from the default, for the API and for links. */
export const postQuery = (view: PostView): Record<string, string | null> => ({ sort: view.sort === "published" ? null : view.sort, order: view.order === "asc" ? "asc" : null, platform: view.platform, q: view.search || null });

/** The sorts for these platforms, with one platform's own names or, across platforms, the shared ones. */
export function sortOptions(platforms: string[]): Array<{ group: string; options: Array<{ value: string; label: string }> }> {
  // Only counts a platform here has. Engagements are defined for X alone.
  const has = new Set(platforms.flatMap((platform) => metricsFor(platform).filter((metric) => metric !== "core_engagements" || platform === "x")));
  const only = platforms.length === 1 ? platforms[0] : undefined;
  const named = METRICS.filter((metric) => has.has(metric)).map((metric) => ({ metric, label: metricLabel(only, metric) }));
  return [
    { group: "Post", options: [{ value: "published", label: "Publish time" }, { value: "engagement_rate", label: "Engagement rate" }] },
    { group: "Latest count", options: named.map(({ metric, label }) => ({ value: metric, label })) },
    { group: "Gained since first reading", options: named.map(({ metric, label }) => ({ value: `growth.${metric}`, label: `${label} gained` })) },
  ];
}
