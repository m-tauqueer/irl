import assert from "node:assert/strict";
import test from "node:test";
import { X_READ_ADAPTER, discoverEligiblePage, planPoll } from "../src/index.js";

const posts = [
  { externalPostId: "old", publishedAt: "2026-10-06T00:00:00.000Z", kind: "post" as const },
  { externalPostId: "cutoff", publishedAt: "2026-10-07T00:00:00.000Z", kind: "post" as const },
  { externalPostId: "reply", publishedAt: "2026-10-07T01:00:00.000Z", kind: "reply" as const },
  { externalPostId: "later", publishedAt: "2026-10-07T02:00:00.000Z", kind: "post" as const },
  { externalPostId: "unknown", publishedAt: null, kind: "post" as const },
];

test("discovery keeps the cutoff, skips replies, and does not advance an incomplete page", () => {
  const blocked = discoverEligiblePage({ posts, cutoff: "2026-10-07T00:00:00.000Z", cursor: null, pageSize: 10, pageComplete: false });
  assert.equal(blocked.advanced, false);
  assert.equal(blocked.nextCursor, null);
  const page = discoverEligiblePage({ posts, cutoff: "2026-10-07T00:00:00.000Z", cursor: null, pageSize: 1, pageComplete: true });
  assert.deepEqual(page.posts.map((post) => post.externalPostId), ["cutoff"]);
  assert.equal(page.nextCursor, "cutoff");
  const next = discoverEligiblePage({ posts, cutoff: "2026-10-07T00:00:00.000Z", cursor: "cutoff", pageSize: 10, pageComplete: true });
  assert.deepEqual(next.posts.map((post) => post.externalPostId), ["later"]);
  assert.equal(next.nextCursor, null);
  assert.throws(() => X_READ_ADAPTER.collect(), /not authorized/);
  assert.equal(X_READ_ADAPTER.autoRecharge, false);
  assert.equal(Object.hasOwn(X_READ_ADAPTER, "publish"), false);
});

test("polling prefers younger posts and does not overlap or pass the age bound", () => {
  const now = new Date("2026-10-07T12:00:00.000Z");
  const posts = [
    { id: "young", publishedAt: new Date("2026-10-07T10:00:00.000Z") },
    { id: "old", publishedAt: new Date("2026-10-01T00:00:00.000Z") },
    { id: "busy", publishedAt: new Date("2026-10-07T11:00:00.000Z") },
  ];
  const plan = planPoll({ now, cadenceMs: 3 * 60 * 60 * 1000, maxAgeMs: 24 * 60 * 60 * 1000, posts, inFlight: ["busy"], enabled: true, lastRunAt: null });
  assert.deepEqual(plan.postIds, ["young"]);
  const second = planPoll({ now, cadenceMs: 3 * 60 * 60 * 1000, maxAgeMs: 24 * 60 * 60 * 1000, posts, inFlight: ["young", "busy"], enabled: true, lastRunAt: now });
  assert.equal(second.due, false);
  const disabled = planPoll({ now, cadenceMs: 1, maxAgeMs: 1, posts, inFlight: [], enabled: false, lastRunAt: null });
  assert.deepEqual(disabled.postIds, []);
});

test("age-aware polling chooses band cadences, bounds old posts and serves younger posts first", async () => {
  const { DEFAULT_POLLING_POLICY: policy, duePosts, postCadenceMs, purposeCadenceMs } = await import("../src/index.js");
  const now = new Date("2026-12-21T12:00:00.000Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const hour = 3_600_000;
  const day = 24 * hour;
  assert.equal(postCadenceMs(policy, { publishedAt: ago(2 * hour), now }), hour);
  assert.equal(postCadenceMs(policy, { publishedAt: ago(3 * day), now }), 4 * hour);
  assert.equal(postCadenceMs(policy, { publishedAt: ago(20 * day), now }), day);
  assert.equal(postCadenceMs(policy, { publishedAt: ago(60 * day), now }), 7 * day);
  assert.equal(postCadenceMs(policy, { publishedAt: ago(91 * day), now }), null);
  assert.equal(postCadenceMs(policy, { publishedAt: null, now }), null);
  const posts = [
    { id: "old-fresh", publishedAt: ago(60 * day), lastObservedAt: ago(day) },
    { id: "young", publishedAt: ago(2 * hour), lastObservedAt: ago(2 * hour) },
    { id: "mid-recent", publishedAt: ago(3 * day), lastObservedAt: ago(hour) },
    { id: "never", publishedAt: ago(10 * day), lastObservedAt: null },
    { id: "beyond", publishedAt: ago(100 * day), lastObservedAt: null },
  ];
  assert.deepEqual(duePosts(policy, { now, posts }).map((post) => post.id), ["young", "never"]);
  assert.deepEqual(duePosts(policy, { now, posts, limit: 1 }).map((post) => post.id), ["young"]);
  assert.equal(purposeCadenceMs(policy, "POST_METRICS"), hour);
  assert.equal(purposeCadenceMs(policy, "DISCOVERY"), 4 * hour);
});
