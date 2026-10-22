import assert from "node:assert/strict";
import test from "node:test";
import { ContractError, SchemaError } from "@ca/contracts";
import { FIXTURE_COLLECTORS, LIVE_X_COLLECTOR, createCollectorRegistry, fixtureCollectorRuntime, postFieldsForAge, productionCollectorRegistry, runtimeFor, assertSourceAttribution, classifyProviderFailure, fixtureIdentityEvidence, isFullyCapable, metricColumns, missingCapabilities, normalizeMetric, verifyDeclaredAuthorship } from "../src/index.js";

test("fixture collectors without impressions or discovery are not fully capable and cannot publish", () => {
  const incomplete = FIXTURE_COLLECTORS.filter((collector) => collector.id !== "fixture-read-complete");
  assert.equal(incomplete.every((collector) => isFullyCapable(collector)), false);
  assert.deepEqual(missingCapabilities(FIXTURE_COLLECTORS[0]!), ["impressions", "replies"]);
  assert.equal(missingCapabilities(FIXTURE_COLLECTORS[1]!).includes("discovery"), true);
  assert.equal(isFullyCapable(FIXTURE_COLLECTORS[2]!), true);
  for (const collector of FIXTURE_COLLECTORS) assert.equal(Object.hasOwn(collector, "publish"), false);
});

test("observations keep missing distinct from zero and reject false official attribution", () => {
  assert.equal(normalizeMetric({ name: "likes", availability: "PRESENT", quality: "EXACT", value: "0" }, "official").column, "0");
  const missing = normalizeMetric({ name: "impressions", availability: "NOT_RETURNED", quality: "EXACT", value: null }, "official");
  assert.equal(missing.column, null);
  const approximate = normalizeMetric({ name: "impressions", availability: "PRESENT", quality: "APPROXIMATE", display: "1.2K" }, "manual");
  assert.equal(approximate.column, null);
  assert.equal(approximate.metadata.display, "1.2K");
  const partial = metricColumns([
    { name: "likes", availability: "PRESENT", quality: "EXACT", value: "2" },
    { name: "impressions", availability: "FETCH_ERROR", quality: "INVALID", value: null },
  ], "official", "post");
  assert.equal(partial.columns.likes, "2");
  assert.equal(partial.columns.impressions, null);
  assert.throws(() => assertSourceAttribution("manual", "OFFICIAL_API"), SchemaError);
  assert.throws(() => normalizeMetric({ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1.2" }, "official"), SchemaError);
});

test("provider failures stay classified and never request a zero snapshot", () => {
  const throttled = classifyProviderFailure({ status: 429, retryAfterSeconds: 12 });
  assert.equal(throttled.kind, "THROTTLE");
  assert.equal(throttled.retryAfterMs, 12000);
  assert.equal(throttled.storeSnapshot, false);
  assert.equal(classifyProviderFailure({ status: 503 }).kind, "TRANSIENT");
  assert.equal(classifyProviderFailure({ status: 403 }).connectionStatus, "REAUTH_REQUIRED");
  assert.equal(classifyProviderFailure({ status: 404 }).deletionState, "DELETED");
  assert.equal(classifyProviderFailure({ status: 422 }).kind, "UNSUPPORTED");
});

test("manual count validation rejects negative and out-of-storage-range exact counters", () => {
  for (const value of ["-1", "9223372036854775808"]) {
    assert.throws(() => metricColumns([{ name: "likes", availability: "PRESENT", quality: "EXACT", value }], "manual", "post"));
  }
});

test("declared post authorship verifies only against provider-returned authors", async () => {
  const evidence = fixtureIdentityEvidence({
    profile: { platform: "x", identityNamespace: "global", externalAccountId: "me", entityType: "profile" },
    posts: [
      { externalPostId: "mine", authorExternalAccountId: "me" },
      { externalPostId: "theirs", authorExternalAccountId: "someone-else" },
    ],
  });
  const profile = await evidence.resolveAuthenticatedProfile();
  const returned = await evidence.lookupPostAuthors(["mine", "theirs", "unknown"]);
  assert.deepEqual(verifyDeclaredAuthorship(profile, ["mine", "theirs", "unknown"], returned), { verified: ["mine"], rejected: ["theirs", "unknown"] });
  const ambiguous = [{ externalPostId: "mine", authorExternalAccountId: "me" }, { externalPostId: "mine", authorExternalAccountId: "other" }];
  assert.deepEqual(verifyDeclaredAuthorship(profile, ["mine"], ambiguous), { verified: [], rejected: ["mine"] });
  assert.deepEqual(verifyDeclaredAuthorship(profile, [], returned), { verified: [], rejected: [] });
});

test("production collector wiring refuses live X and cannot hold a fixture; private fields expire by post age only", async () => {
  const refused = (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE";
  const production = productionCollectorRegistry();
  assert.equal(production.resolve("x-oauth-pkce-v1"), LIVE_X_COLLECTOR);
  assert.equal(Object.isFrozen(LIVE_X_COLLECTOR), true);
  for (const purpose of ["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS"] as const) assert.throws(() => runtimeFor(production, "x-oauth-pkce-v1", purpose), refused);
  assert.throws(() => runtimeFor(production, "fixture-1", "POST_METRICS"), refused);
  const context = { scopeId: "s", accountId: "a", bindingId: "b", signal: new AbortController().signal };
  await assert.rejects(() => LIVE_X_COLLECTOR.fetchPostMetrics(context, { externalPostIds: ["1"], fields: ["likes"] }), refused);
  await assert.rejects(() => LIVE_X_COLLECTOR.discoverPage(context, null), refused);
  assert.equal(Object.hasOwn(LIVE_X_COLLECTOR, "publish"), false);

  const fixture = fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS[2]! });
  // A renamed fixture is still a fixture: identity, not name, keeps it out of production.
  const renamed = fixtureCollectorRuntime({ adapterVersion: "x-oauth-pkce-v1", definition: FIXTURE_COLLECTORS[2]! });
  assert.throws(() => createCollectorRegistry([renamed], { allowFixtures: false }));
  assert.throws(() => createCollectorRegistry([fixture], { allowFixtures: true, nodeEnv: "production" }));
  const testing = createCollectorRegistry([fixture], { allowFixtures: true, nodeEnv: "test" });
  assert.equal(runtimeFor(testing, "fixture-1", "POST_METRICS"), fixture);
  // A collector without discovery is never substituted by another one.
  const noDiscovery = createCollectorRegistry([fixtureCollectorRuntime({ adapterVersion: "fixture-2", definition: FIXTURE_COLLECTORS[1]! }), fixture], { allowFixtures: true });
  assert.throws(() => runtimeFor(noDiscovery, "fixture-2", "DISCOVERY"), refused);

  const now = new Date("2026-12-21T00:00:00.000Z");
  const young = postFieldsForAge(FIXTURE_COLLECTORS[2]!, { publishedAt: new Date(now.getTime() - 29 * 86_400_000), now });
  assert.deepEqual(young, { request: ["impressions", "likes", "replies", "reposts"], windowExpired: [] });
  const old = postFieldsForAge(FIXTURE_COLLECTORS[2]!, { publishedAt: new Date(now.getTime() - 31 * 86_400_000), now });
  assert.deepEqual(old, { request: ["likes", "replies", "reposts"], windowExpired: ["impressions"] });
});

test("copied or hand-built runtimes cannot enter any registry and the live definition cannot be changed", () => {
  const fixture = fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: FIXTURE_COLLECTORS[2]! });
  assert.throws(() => createCollectorRegistry([{ ...fixture }], { allowFixtures: true }));
  assert.throws(() => createCollectorRegistry([{ ...LIVE_X_COLLECTOR, available: true }], { allowFixtures: false }));
  assert.throws(() => { (LIVE_X_COLLECTOR.definition.postMetrics as { supported: boolean }).supported = true; });
  assert.equal(LIVE_X_COLLECTOR.definition.postMetrics.supported, false);
});
