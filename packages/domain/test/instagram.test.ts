import assert from "node:assert/strict";
import test from "node:test";
import { ProviderCallError } from "../src/collectors.js";
import {
  classifyInstagramError, instagramCallError, instagramEligibility, instagramMetricFields, mapInstagramDiscoveryPage, mapInstagramInsights,
  INSTAGRAM_DEPRECATED_METRICS, INSTAGRAM_MEDIA_METRICS,
} from "../src/instagram.js";

const observedAt = new Date("2026-12-20T00:00:00Z");
const item = (id: string, extra: object = {}) => ({ id, media_type: "IMAGE", media_product_type: "FEED", timestamp: "2026-12-10T10:00:00+0000", username: "fake_owner", ...extra });
const discover = (payload: unknown, extra: object = {}) => mapInstagramDiscoveryPage(payload, { username: "fake_owner", observedAt, cutoff: new Date("2026-12-01T00:00:00Z"), requestedCursor: null, ...extra });
const paging = { cursors: { after: "FAKE_CURSOR_2" }, next: "https://fake.invalid/steal?after=EVIL" };
const status = (expected: number) => (error: unknown) => error instanceof ProviderCallError && error.status === expected;
const insights = (payload: unknown, extra: object = {}) => mapInstagramInsights(payload, { kind: "FEED", requested: instagramMetricFields("FEED").core, observedAt, publishedAt: new Date("2026-12-10T00:00:00Z"), ...extra });

test("only professional accounts are eligible and status loss is detected", () => {
  assert.equal(instagramEligibility("BUSINESS").eligible, true);
  assert.equal(instagramEligibility("Media_Creator").eligible, true);
  assert.deepEqual(instagramEligibility("PERSONAL"), { eligible: false, reason: "PERSONAL_ACCOUNT" });
  assert.deepEqual(instagramEligibility("PERSONAL", true), { eligible: false, reason: "PROFESSIONAL_STATUS_LOST" });
  assert.deepEqual(instagramEligibility(undefined), { eligible: false, reason: "UNKNOWN_ACCOUNT_TYPE" });
});

test("discovery keeps owned eligible media and only the cursor", () => {
  const result = discover({ paging, data: [
    item("fake-1"), item("fake-2", { media_type: "VIDEO", media_product_type: "REELS" }), item("fake-3", { media_product_type: "STORY" }),
    item("fake-4", { media_product_type: "AD" }), item("fake-5", { username: "someone_fake" }), item("fake-6", { timestamp: "2026-11-01T00:00:00+0000" }),
    item("fake-7", { media_type: "VIDEO", media_product_type: undefined }),
  ] });
  assert.deepEqual(result.media.map((entry) => [entry.externalPostId, entry.kind]), [["fake-1", "FEED"], ["fake-2", "REELS"], ["fake-7", null]]);
  assert.deepEqual(result.excluded.map((entry) => entry.reason), ["STORY", "UNSUPPORTED_MEDIA", "NOT_OWNED", "BEFORE_CUTOFF"]);
  assert.equal(result.page.nextCursor, "FAKE_CURSOR_2");
  assert.equal(result.page.posts[0]?.publishedAt?.toISOString(), "2026-12-10T10:00:00.000Z");
  assert.ok(!JSON.stringify(result).includes("fake.invalid"));
});

test("discovery stops at the end or cutoff, continues past an empty page and rejects bad cursors", () => {
  assert.equal(discover({ data: [item("a")], paging: { cursors: { after: "LAST" } } }).page.nextCursor, null);
  assert.equal(discover({ data: [], paging }).page.nextCursor, "FAKE_CURSOR_2");
  assert.equal(discover({ data: [item("a", { timestamp: "2026-11-01T00:00:00+0000" })], paging }).page.nextCursor, null);
  assert.throws(() => discover({ data: [], paging }, { requestedCursor: "FAKE_CURSOR_2" }), status(502));
  assert.throws(() => discover({ data: [], paging }, { seenCursors: new Set(["FAKE_CURSOR_2"]) }), status(502));
  assert.throws(() => discover({ data: [], paging: { next: "https://fake.invalid" } }), status(502));
  assert.throws(() => discover({ data: [], paging: { next: "x", cursors: { after: "https://fake.invalid" } } }), status(502));
  for (const bad of [null, {}, { data: [{}] }, { data: [item("a", { timestamp: "nope" })] }]) assert.throws(() => discover(bad), status(502));
});

test("requested fields follow media type and never include retired metrics", () => {
  assert.deepEqual(instagramMetricFields("REELS"), { core: ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions"], supplemental: ["viewers", "reposts"] });
  assert.deepEqual(instagramMetricFields("FEED", "instagram_login").supplemental, []);
  assert.deepEqual(instagramMetricFields("STORY"), { core: [], supplemental: [] });
  assert.ok(INSTAGRAM_MEDIA_METRICS.every((entry) => !INSTAGRAM_DEPRECATED_METRICS.includes(entry.providerField) && !entry.key.includes("impressions")));
});

test("insights keep explicit zero, mark absence missing and flag retired metrics", () => {
  const result = insights({ data: [
    { name: "views", period: "lifetime", values: [{ value: 12 }], description: "fake definition" }, { name: "likes", values: [{ value: 0 }] },
    { name: "saved", values: [{ value: 3 }] }, { name: "comments", values: [] }, { name: "shares", values: [{ value: -1 }] }, { name: "impressions", values: [{ value: 999 }] },
  ] });
  const by = new Map(result.metrics.map((entry) => [entry.name, entry]));
  assert.equal(by.get("views")?.value, "12");
  assert.equal(by.get("likes")?.value, "0");
  assert.equal(by.get("saves")?.value, "3");
  assert.deepEqual(by.get("comments"), { name: "comments", availability: "NOT_RETURNED", quality: "EXACT", value: null });
  assert.equal(by.get("reach")?.availability, "NOT_RETURNED");
  assert.equal(by.get("shares")?.quality, "INVALID");
  assert.equal(by.has("impressions"), false);
  assert.deepEqual(result.deprecatedReturned, ["impressions"]);
  assert.equal(result.metadata.reach?.estimated, true);
  assert.equal(result.metadata.views?.providerDefinition, "fake definition");
  assert.equal(result.metadata.views?.delayedSince.toISOString(), "2026-12-18T00:00:00.000Z");
});

test("missing insights carry the documented reason", () => {
  const reasons = (payload: unknown, extra: object = {}) => [...new Set(insights(payload, extra).metrics.map((entry) => entry.availability))];
  assert.deepEqual(reasons({ data: [] }), ["NOT_RETURNED"]);
  assert.deepEqual(reasons({ data: [] }, { publishedAt: new Date("2024-01-01T00:00:00Z") }), ["WINDOW_EXPIRED"]);
  assert.deepEqual(reasons({ data: [] }, { kind: "STORY" }), ["UNSUPPORTED"]);
  assert.deepEqual(reasons(null, { failure: "PERMISSION_DENIED" }), ["PERMISSION_DENIED"]);
  assert.deepEqual(reasons({ error: { code: 10, message: "Not enough viewers for the media to show insights" } }), ["NOT_RETURNED"]);
  assert.throws(() => insights({ error: { code: 190 } }), status(401));
  assert.throws(() => insights({}), status(502));
});

test("provider errors map to statuses the shared classifier understands", () => {
  const reason = (httpStatus: number, error: object) => classifyInstagramError({ httpStatus, body: { error } }).reason;
  assert.equal(reason(400, { code: 80002 }), "THROTTLED");
  assert.equal(reason(429, {}), "THROTTLED");
  assert.equal(reason(400, { code: 190 }), "TOKEN_EXPIRED");
  assert.equal(reason(400, { code: 10, message: "fake" }), "PERMISSION_LOST");
  assert.equal(reason(400, { code: 10, message: "(#10) Access is denied because the instagram account type is not business or creator." }), "PROFESSIONAL_STATUS_LOST");
  assert.equal(reason(400, { code: 100, error_subcode: 33 }), "MEDIA_UNAVAILABLE");
  assert.equal(classifyInstagramError({ httpStatus: 400, body: { error: { code: 100, error_subcode: 33 } } }).status, 422);
  assert.equal(reason(400, { code: 100 }), "UNSUPPORTED_REQUEST");
  assert.equal(reason(500, {}), "TRANSIENT");
  const throttled = instagramCallError({ httpStatus: 400, body: { error: { code: 4 } }, retryAfterSeconds: 60 });
  assert.deepEqual([throttled.status, throttled.retryAfterSeconds], [429, 60]);
});
