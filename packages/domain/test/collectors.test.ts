import assert from "node:assert/strict";
import test from "node:test";
import { SchemaError } from "@ca/contracts";
import { FIXTURE_COLLECTORS, assertSourceAttribution, classifyProviderFailure, fixtureIdentityEvidence, isFullyCapable, metricColumns, missingCapabilities, normalizeMetric, verifyDeclaredAuthorship } from "../src/index.js";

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
