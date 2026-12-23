import { POST_COUNTERS, SchemaError, parseMetricValue, type Availability, type Quality } from "@ca/contracts";

/** The counts a collector may store. Entry by hand and import take every counter of the platform (decision 0025). */
const OFFICIAL_POST_FIELDS = ["impressions", "likes", "replies", "reposts"] as const;
const ACCOUNT_FIELDS = ["followers", "following", "totalPosts"] as const;
const EXACT_INTEGER = /^-?(?:0|[1-9]\d*)$/;

/** A time this far ahead comes from a fast clock, not from the future. */
export const CLOCK_SKEW_MS = 60 * 1000;

export interface MetricDraft {
  name: string;
  availability: Availability;
  quality: Quality;
  value?: string | null;
  display?: string | null;
}

export interface NormalizedMetric {
  column: string | null;
  metadata: { availability: Availability; quality: Quality; value?: string; display?: string };
}

export function normalizeMetric(metric: MetricDraft, writer: "official" | "manual"): NormalizedMetric {
  if (writer === "manual" && metric.quality === "INVALID") throw new SchemaError();
  const parsed = parseMetricValue({
    availability: metric.availability,
    quality: metric.quality,
    value: metric.availability !== "PRESENT" ? null : metric.quality === "APPROXIMATE" ? (metric.display ?? metric.value ?? null) : (metric.value ?? null),
    unit: "count",
    metricDefinitionVersion: "observation-manual-stub-v1",
    sourceVersion: writer,
  });
  if (parsed.availability !== "PRESENT") {
    return { column: null, metadata: { availability: parsed.availability, quality: parsed.quality } };
  }
  if (parsed.quality === "APPROXIMATE") {
    const display = metric.display ?? parsed.value;
    if (!display || EXACT_INTEGER.test(display)) throw new SchemaError();
    return { column: null, metadata: { availability: "PRESENT", quality: "APPROXIMATE", display } };
  }
  return { column: parsed.value, metadata: { availability: "PRESENT", quality: "EXACT", value: parsed.value ?? undefined } };
}

export function assertObservationTime(input: { publishedAt?: Date | null; observedAt: Date; collectedAt: Date }): void {
  if (Number.isNaN(input.observedAt.getTime()) || Number.isNaN(input.collectedAt.getTime())) throw new SchemaError();
  if (input.collectedAt.getTime() < input.observedAt.getTime()) throw new SchemaError();
  if (input.publishedAt && input.observedAt.getTime() < input.publishedAt.getTime()) throw new SchemaError();
}

export function assertSourceAttribution(writer: "official" | "manual", sourceKind: "OFFICIAL_API" | "MANUAL" | "IMPORT"): void {
  if (writer === "manual" && sourceKind === "OFFICIAL_API") throw new SchemaError();
  if (writer === "official" && sourceKind !== "OFFICIAL_API") throw new SchemaError();
}

export function metricColumns(metrics: MetricDraft[], writer: "official" | "manual", kind: "post" | "account"): { columns: Record<string, string | null>; metadata: Record<string, unknown> } {
  const allowed = new Set<string>(kind === "account" ? ACCOUNT_FIELDS : writer === "official" ? OFFICIAL_POST_FIELDS : POST_COUNTERS);
  const columns: Record<string, string | null> = {};
  const metadata: Record<string, unknown> = {};
  for (const metric of metrics) {
    if (!allowed.has(metric.name) || metadata[metric.name]) throw new SchemaError();
    const normalized = normalizeMetric(metric, writer);
    const columnName = metric.name === "totalPosts" ? "total_posts" : metric.name;
    columns[columnName] = normalized.column;
    metadata[metric.name === "totalPosts" ? "total_posts" : metric.name] = normalized.metadata;
  }
  return { columns, metadata };
}
