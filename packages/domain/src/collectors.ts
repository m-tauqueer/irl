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

// Provider-verified identity evidence for a stub-to-official upgrade.
// A live adapter answers from an authenticated provider session; fixtures answer from declared data.
export interface ProviderProfileEvidence {
  platform: string;
  identityNamespace: string;
  externalAccountId: string;
  entityType: string;
  displayHandle?: string | null;
  displayName?: string | null;
}

export interface ProviderPostAuthorship {
  externalPostId: string;
  authorExternalAccountId: string;
}

export interface IdentityEvidenceCollector {
  collectorId: string;
  adapterVersion: string;
  resolveAuthenticatedProfile(): Promise<ProviderProfileEvidence>;
  lookupPostAuthors(externalPostIds: string[]): Promise<ProviderPostAuthorship[]>;
}

// The server builds a collector from the stub's own stored provider login; callers never supply evidence directly.
export type IdentityEvidenceAdapter = (session: { accessToken: string }) => IdentityEvidenceCollector;

// Fixture collectors are recognised by object identity, not by name, so renaming cannot bypass the production refusal.
const FIXTURE_EVIDENCE = new WeakSet<IdentityEvidenceCollector>();

export function isFixtureEvidence(collector: IdentityEvidenceCollector): boolean {
  return FIXTURE_EVIDENCE.has(collector);
}

export function fixtureIdentityEvidence(input: { profile: ProviderProfileEvidence; posts: ProviderPostAuthorship[] }): IdentityEvidenceCollector {
  const collector: IdentityEvidenceCollector = {
    collectorId: "fixture-identity-evidence",
    adapterVersion: "fixture-1",
    resolveAuthenticatedProfile: async () => ({ ...input.profile }),
    lookupPostAuthors: async (externalPostIds) => input.posts.filter((post) => externalPostIds.includes(post.externalPostId)).map((post) => ({ ...post })),
  };
  FIXTURE_EVIDENCE.add(collector);
  return collector;
}

// A declared post is verified only when the provider returned it with the authenticated profile as author.
// A post the provider did not return is not verified.
export function verifyDeclaredAuthorship(
  profile: Pick<ProviderProfileEvidence, "externalAccountId">,
  declaredExternalPostIds: string[],
  returned: ProviderPostAuthorship[],
): { verified: string[]; rejected: string[] } {
  const authors = new Map<string, Set<string>>();
  for (const post of returned) {
    const set = authors.get(post.externalPostId) ?? new Set<string>();
    set.add(post.authorExternalAccountId);
    authors.set(post.externalPostId, set);
  }
  const verified: string[] = [];
  const rejected: string[] = [];
  for (const id of declaredExternalPostIds) {
    const set = authors.get(id);
    if (set && set.size === 1 && set.has(profile.externalAccountId)) verified.push(id);
    else rejected.push(id);
  }
  return { verified, rejected };
}
