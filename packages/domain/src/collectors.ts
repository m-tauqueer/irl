export interface CollectorDefinition {
  id: string;
  platform: "x" | "linkedin" | "instagram" | "reddit";
  adapterVersion: string;
  capabilityVersion: string;
  policyVersion: string;
  authorization: { grant: "oauth_pkce"; permissions: string[] };
  discovery: { supported: boolean; pageSize: number } | null;
  postMetrics: { supported: boolean; fields: string[] };
  accountMetrics: { supported: boolean; fields: string[] };
  replies: { supported: boolean } | null;
  limits: { batchSize: number; maxPageSize: number };
}

const registry = new Map<string, CollectorDefinition>();

export function registerCollector(definition: CollectorDefinition): void {
  if (registry.has(definition.id)) return;
  registry.set(definition.id, definition);
}

export function collectorById(id: string): CollectorDefinition | undefined {
  return registry.get(id);
}

export function isFullyCapable(definition: CollectorDefinition): boolean {
  return definition.discovery?.supported === true
    && definition.postMetrics.supported
    && definition.postMetrics.fields.includes("impressions")
    && definition.accountMetrics.supported
    && definition.accountMetrics.fields.includes("followers");
}

export function missingCapabilities(definition: CollectorDefinition): string[] {
  const missing: string[] = [];
  if (!definition.discovery?.supported) missing.push("discovery");
  if (!definition.postMetrics.fields.includes("impressions")) missing.push("impressions");
  if (!definition.accountMetrics.fields.includes("followers")) missing.push("followers");
  if (!definition.replies?.supported) missing.push("replies");
  return missing;
}

export const FIXTURE_COLLECTORS: CollectorDefinition[] = [
  {
    id: "fixture-no-impressions",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-no-impressions",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read"] },
    discovery: { supported: true, pageSize: 100 },
    postMetrics: { supported: true, fields: ["likes", "replies", "reposts"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: null,
    limits: { batchSize: 100, maxPageSize: 100 },
  },
  {
    id: "fixture-no-discovery",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-no-discovery",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read"] },
    discovery: null,
    postMetrics: { supported: true, fields: ["impressions", "likes"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: { supported: false },
    limits: { batchSize: 100, maxPageSize: 100 },
  },
  {
    id: "fixture-read-complete",
    platform: "x",
    adapterVersion: "fixture-1",
    capabilityVersion: "fixture-read-complete",
    policyVersion: "observation-manual-stub-v1",
    authorization: { grant: "oauth_pkce", permissions: ["tweet.read", "users.read"] },
    discovery: { supported: true, pageSize: 100 },
    postMetrics: { supported: true, fields: ["impressions", "likes", "replies", "reposts"] },
    accountMetrics: { supported: true, fields: ["followers"] },
    replies: { supported: true },
    limits: { batchSize: 100, maxPageSize: 100 },
  },
];

for (const collector of FIXTURE_COLLECTORS) registerCollector(collector);
