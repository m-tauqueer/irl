import assert from "node:assert/strict";
import test from "node:test";
import { ContractError, SchemaError } from "@ca/contracts";
import * as d from "../src/index.js";

const ORG = "urn:li:organization:42";
const ME = "urn:li:person:42";
const POST = "urn:li:share:100";
const UGC = "urn:li:ugcPost:101";
const at = new Date("2026-12-01T00:00:00Z");
const code = (expected: string) => (error: unknown) => error instanceof ContractError && error.code === expected;
const values = (post: d.LinkedInMappedPost) => Object.fromEntries(post.metrics.map((m) => [m.name, m.availability === "PRESENT" ? m.value : m.availability]));
const row = (id: string, created: string, extra = {}) => ({ id, author: ORG, createdAt: Date.parse(created), publishedAt: Date.parse(created), ...extra });
const page = (rows: unknown[], next?: number) => ({ elements: rows, paging: { links: next === undefined ? [] : [{ rel: "next", href: `/rest/posts?q=author&start=${next}&count=100` }] } });

test("member and organization identities with the same id never collide", () => {
  const member = d.parseLinkedInMember(ME);
  const organization = d.parseLinkedInOrganization(ORG);
  assert.notEqual(d.linkedInIdentityKey(member), d.linkedInIdentityKey(organization));
  for (const bad of [ORG, "42", 42, null, `${ME} `, "urn:li:person:"]) assert.throws(() => d.parseLinkedInMember(bad), SchemaError);
  for (const bad of [ME, "42", 42, "urn:li:organization:abc", "urn:li:organizationBrand:42"]) assert.throws(() => d.parseLinkedInOrganization(bad), SchemaError);
  assert.throws(() => d.parseLinkedInPostUrn("urn:li:activity:100"), SchemaError);
});

test("profile metrics keep a real zero apart from a missing metric and are not storable", () => {
  const mapped = d.mapLinkedInProfilePostMetrics({ postUrn: POST, observedAt: at, payloads: {
    IMPRESSION: { elements: [{ metricType: "IMPRESSION", count: 9, targetEntity: { share: POST } }] },
    REACTION: { elements: [{ metricType: "REACTION", count: 0 }] },
    COMMENT: { elements: [] },
  } });
  assert.deepEqual(values(mapped), { impressions: "9", likes: "0", replies: "NOT_RETURNED", reposts: "NOT_RETURNED" });
  assert.equal(mapped.mayStore, false);
  assert.equal(mapped.mapperId, d.LINKEDIN_MAPPER_ID);
  assert.equal(d.metricColumns(mapped.metrics, "official", "post").columns.replies, null);
});

test("malformed profile payloads are rejected", () => {
  for (const payload of [null, {}, { elements: [{ metricType: "COMMENT", count: 1 }] }, { elements: [{ metricType: "IMPRESSION", count: 1.5 }] }, { elements: [{ metricType: "IMPRESSION", count: -1 }] }, { elements: [{ metricType: "IMPRESSION", count: 1, targetEntity: { share: "urn:li:share:9" } }] }]) {
    assert.throws(() => d.mapLinkedInProfilePostMetrics({ postUrn: POST, observedAt: at, payloads: { IMPRESSION: payload } }), SchemaError);
  }
});

const stats = (totalShareStatistics: unknown, extra = {}) => ({ elements: [{ organizationalEntity: ORG, share: POST, totalShareStatistics, ...extra }] });
const mapStats = (payload: unknown, observedAt = at) => d.mapLinkedInPageShareStatistics({ organizationUrn: ORG, postUrns: [POST, UGC], observedAt, payload });

test("omitted page metrics and omitted posts are missing, never zero", () => {
  const [first, second] = mapStats(stats({ impressionCount: 10, likeCount: 0 }));
  assert.deepEqual(values(first!), { impressions: "10", likes: "0", replies: "NOT_RETURNED", reposts: "NOT_RETURNED" });
  assert.deepEqual(new Set(Object.values(values(second!))), new Set(["NOT_RETURNED"]));
  assert.equal(first!.mayStore, false);
});

test("counter corrections, including negative likes, are preserved", () => {
  const before = mapStats(stats({ impressionCount: 10, likeCount: 5 }))[0]!;
  const after = mapStats(stats({ impressionCount: 8, likeCount: -1 }), new Date(at.getTime() + 1000))[0]!;
  assert.equal(values(after).impressions, "8");
  assert.equal(values(after).likes, "-1");
  // The shared storage contract refuses negative counters today. It must refuse, not turn the value into zero.
  assert.throws(() => d.metricColumns(after.metrics, "official", "post"), SchemaError);
  assert.notEqual(before.observationKey, after.observationKey);
});

test("page statistics for another page, an unrequested post or a bad shape are rejected", () => {
  for (const payload of [stats({}, { organizationalEntity: "urn:li:organization:7" }), stats({}, { share: "urn:li:share:9" }), stats(null), stats({ impressionCount: "many" }), []]) {
    assert.throws(() => mapStats(payload), SchemaError);
  }
});

test("page discovery follows next past a short page, resumes and stops at the cutoff", () => {
  const start = d.startLinkedInDiscovery(ORG, new Date("2026-11-01T00:00:00Z"));
  const one = d.mapLinkedInPageDiscovery({ checkpoint: start, observedAt: at, payload: page([row(POST, "2026-11-20T00:00:00Z"), row("urn:li:share:7", "2026-11-19T00:00:00Z", { adContext: { isDsc: true } })], 100) });
  assert.deepEqual([one.posts.length, one.sponsoredSkipped, one.checkpoint.nextStart, one.checkpoint.status], [1, 1, 100, "RUNNING"]);
  const resumed = d.resumeLinkedInDiscovery(JSON.parse(JSON.stringify(one.checkpoint)), ORG);
  const two = d.mapLinkedInPageDiscovery({ checkpoint: resumed, observedAt: at, payload: page([row(UGC, "2026-11-05T00:00:00Z"), row("urn:li:share:8", "2026-10-01T00:00:00Z")], 200) });
  assert.deepEqual(two.posts.map((post) => post.externalPostId), [UGC]);
  assert.equal(two.checkpoint.status, "COMPLETE");
  assert.throws(() => d.resumeLinkedInDiscovery(one.checkpoint, "urn:li:organization:7"), SchemaError);
});

test("a non-advancing cursor is refused and the page bound is resumable", () => {
  const start = d.startLinkedInDiscovery(ORG, new Date(0));
  assert.throws(() => d.mapLinkedInPageDiscovery({ checkpoint: start, observedAt: at, payload: page([], 0) }), SchemaError);
  const bound = d.mapLinkedInPageDiscovery({ checkpoint: start, observedAt: at, payload: page([], 100), maxPages: 1 }).checkpoint;
  assert.equal(bound.status, "PAGE_BOUND");
  assert.throws(() => d.mapLinkedInPageDiscovery({ checkpoint: bound, observedAt: at, payload: page([]) }), SchemaError);
  const resumed = d.resumeLinkedInDiscovery(bound, ORG);
  assert.deepEqual([resumed.status, resumed.nextStart, resumed.pagesRead], ["RUNNING", 100, 0]);
});

test("only an approved administrator of this page passes the role check", () => {
  const ask = { organizationUrn: ORG, memberUrn: ME };
  const acl = (extra = {}) => ({ elements: [{ organization: ORG, roleAssignee: ME, role: "ADMINISTRATOR", state: "APPROVED", ...extra }] });
  assert.equal(d.hasApprovedLinkedInPageRole(acl(), ask), true);
  assert.equal(d.hasApprovedLinkedInPageRole(acl({ organization: undefined, organizationTarget: ORG }), ask), true);
  for (const extra of [{ state: "REVOKED" }, { state: "REQUESTED" }, { role: "ANALYST" }, { organization: "urn:li:organization:7" }, { roleAssignee: "urn:li:person:7" }]) {
    assert.throws(() => d.assertLinkedInPageRole(acl(extra), ask), (error) => d.mapLinkedInFailure(error, "account").availability === "PERMISSION_DENIED");
  }
});

test("provider failures map to existing codes", () => {
  const fail = (status: number, target: "post" | "account" = "post", retry: number | null = null) => d.mapLinkedInFailure(new d.ProviderCallError(status, retry), target);
  assert.equal(fail(401).code, "REAUTH_REQUIRED");
  assert.equal(fail(401).classified.connectionStatus, "REAUTH_REQUIRED");
  assert.equal(fail(403).classified.kind, "PERMISSION");
  assert.equal(fail(429, "post", 30).code, "PROVIDER_RATE_LIMITED");
  assert.equal(fail(429, "post", 30).classified.retryAfterMs, 30_000);
  assert.equal(fail(404).classified.deletionState, "DELETED");
  assert.equal(fail(404, "account").classified.deletionState, null);
  assert.equal(d.mapLinkedInFailure(new SchemaError(), "post").availability, "FETCH_ERROR");
  assert.equal(d.linkedInPostFailure(POST, new d.ProviderCallError(404)).error, "NOT_FOUND");
  assert.equal(d.parseLinkedInRetryAfter("60", at), 60);
  assert.equal(d.parseLinkedInRetryAfter("Tue, 01 Dec 2026 00:00:10 GMT", at), 10);
  assert.equal(d.parseLinkedInRetryAfter("soon", at), null);
});

test("policy denies personal storage, long retention, external AI and write scopes", () => {
  assert.equal(d.LINKEDIN_POLICY.storePersonalProfileApiMetrics, false);
  assert.equal(d.LINKEDIN_POLICY.storePageApiMetrics, false);
  assert.equal(d.LINKEDIN_POLICY.requestWriteCapablePageScope, false);
  assert.equal([...d.LINKEDIN_PAGE_SCOPES, ...d.LINKEDIN_PROFILE_SCOPES].some((scope) => /^r?w_/.test(scope)), false);
  assert.throws(() => d.assertLinkedInExternalAiAllowed("api"), code("AI_POLICY_BLOCKED"));
  const edge = at.getTime() + 365 * 86_400_000;
  assert.equal(d.isLinkedInPageStatExpired(at, new Date(edge - 1)), false);
  assert.equal(d.isLinkedInPageStatExpired(at, new Date(edge)), true);
  assert.throws(() => d.linkedInPageStatExpiresAt(at, 366), SchemaError);
});

test("profile discovery and every live call are unavailable, and production refuses LinkedIn fixtures", async () => {
  assert.throws(() => d.discoverLinkedInProfilePosts(), code("CAPABILITY_UNAVAILABLE"));
  const live = d.LIVE_LINKEDIN_COLLECTOR;
  const context = { scopeId: "s", accountId: "a", bindingId: "b", signal: new AbortController().signal };
  assert.throws(() => live.estimateUnits("DISCOVERY", 1), code("CAPABILITY_UNAVAILABLE"));
  await assert.rejects(live.discoverPage(context, null), code("CAPABILITY_UNAVAILABLE"));
  await assert.rejects(live.fetchPostMetrics(context, { externalPostIds: [], fields: [] }), code("CAPABILITY_UNAVAILABLE"));
  await assert.rejects(live.fetchAccountMetrics(context), code("CAPABILITY_UNAVAILABLE"));
  assert.throws(() => d.runtimeFor(d.productionCollectorRegistry(), live.adapterVersion, "POST_METRICS"), code("CAPABILITY_UNAVAILABLE"));
  const fixture = d.fixtureCollectorRuntime({ adapterVersion: live.adapterVersion, definition: live.definition });
  assert.throws(() => d.createCollectorRegistry([fixture], { allowFixtures: true, nodeEnv: "production" }));
});
