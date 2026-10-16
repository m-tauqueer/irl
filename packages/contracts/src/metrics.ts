import { SchemaError } from "./errors.js";

export const AVAILABILITY = [
  "PRESENT",
  "UNSUPPORTED",
  "PERMISSION_DENIED",
  "WINDOW_EXPIRED",
  "NOT_RETURNED",
  "FETCH_ERROR",
] as const;

export const QUALITY = ["EXACT", "APPROXIMATE", "INVALID"] as const;

export type Availability = (typeof AVAILABILITY)[number];
export type Quality = (typeof QUALITY)[number];

export interface MetricValue {
  availability: Availability;
  quality: Quality;
  value: string | null;
  unit: string;
  metricDefinitionVersion: string;
  sourceVersion: string;
}

export interface VersionEnvelope {
  metricDefinitionVersion: string;
  sourceVersion: string;
  algorithmVersion?: string;
}

const EXACT_INTEGER = /^-?(?:0|[1-9]\d*)$/;

export function parseMetricValue(input: MetricValue): MetricValue {
  if (!AVAILABILITY.includes(input.availability) || !QUALITY.includes(input.quality)) throw new SchemaError();
  if (input.unit.trim() === "" || input.metricDefinitionVersion.trim() === "" || input.sourceVersion.trim() === "") {
    throw new SchemaError();
  }
  if (input.availability === "PRESENT" && input.quality === "INVALID") {
    throw new SchemaError();
  }
  if (input.availability !== "PRESENT") {
    if (input.value !== null) {
      throw new SchemaError();
    }
    return input;
  }
  if (input.value === null || input.value.trim() === "") {
    throw new SchemaError();
  }
  if (input.quality === "EXACT" && !EXACT_INTEGER.test(input.value)) {
    throw new SchemaError();
  }
  if (input.quality === "EXACT" && input.unit === "count" && (BigInt(input.value) < 0n || BigInt(input.value) > 9223372036854775807n)) throw new SchemaError();
  if (input.quality === "APPROXIMATE" && EXACT_INTEGER.test(input.value)) {
    throw new SchemaError();
  }
  return input;
}

export function parseVersionEnvelope(input: VersionEnvelope): VersionEnvelope {
  if (input.metricDefinitionVersion.trim() === "" || input.sourceVersion.trim() === "") {
    throw new SchemaError();
  }
  if (input.algorithmVersion !== undefined && input.algorithmVersion.trim() === "") {
    throw new SchemaError();
  }
  return input;
}
