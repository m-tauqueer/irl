import assert from "node:assert/strict";
import test from "node:test";
import { tickText, niceTicks, place, runs, timeTicks, type ChartPoint } from "../lib/series.ts";
import { healthOf, type AccountHealth, type AccountStatus } from "../lib/health.ts";
import { replacedText } from "../lib/analytics.ts";
import { pageQuery, selectionFrom } from "../lib/range.ts";

const box = { width: 100, height: 100 };
const at = (hour: number) => new Date(Date.UTC(2026, 9, 7, hour)).toISOString();
const place4 = (points: ChartPoint[]) => place(points, box, { from: Date.parse(at(0)), to: Date.parse(at(10)), low: 0, high: 100 });

test("points sit at their stored time, not at even steps", () => {
  assert.deepEqual(place4([{ at: at(0), value: "0" }, { at: at(1), value: "50" }, { at: at(10), value: "100" }]).map((point) => [Math.round(point.x), point.y]), [[0, 100], [10, 50], [100, 0]]);
  assert.equal(place([{ at: at(3), value: "7" }], box, { from: Date.parse(at(3)), to: Date.parse(at(3)), low: 0, high: 7 })[0]!.x, 50);
});

test("a missing value has no position and breaks the line; it is never zero", () => {
  const placed = place4([{ at: at(0), value: "10" }, { at: at(1), value: null, missing: "the fetch failed" }, { at: at(2), value: "30" }, { at: at(3), value: "40" }]);
  assert.equal(placed[1]!.y, null);
  assert.deepEqual(runs(placed).map((run) => run.map((point) => point.value)), [["10"], ["30", "40"]]);
});

test("a source change or a collection gap breaks the line", () => {
  assert.equal(runs(place4([{ at: at(0), value: "1", segment: "a" }, { at: at(1), value: "2", segment: "b" }])).length, 2);
  const paused = [0, 1, 2, 9].map((hour) => ({ at: at(hour), value: "5", gapBefore: hour === 9 }));
  assert.deepEqual(runs(place4(paused)).map((run) => run.length), [3, 1]);
});

test("ticks are whole counts and round UTC times", () => {
  assert.deepEqual(niceTicks(0, 3), [0, 1, 2, 3]);
  assert.ok(niceTicks(18_240, 20_310).every((tick) => tick % 500 === 0));
  for (const [low, high] of [[1_200_000, 1_202_000], [18_240, 18_256], [0, 9_000]] as const) {
    const ticks = niceTicks(low, high);
    const labels = ticks.map((tick) => tickText(tick, ticks[1]! - ticks[0]!));
    assert.equal(new Set(labels).size, ticks.length, labels.join(" "));
  }
  assert.ok(niceTicks(2 ** 60, 2 ** 60 + 1).length <= 12);
  assert.deepEqual(timeTicks(Date.parse(at(1)), Date.parse(at(9)), 4).map((tick) => new Date(tick).getUTCHours()), [3, 6, 9]);
});

const NOW = new Date("2026-12-22T12:00:00.000Z");
const account = (connectionStatus: string): AccountHealth => ({ accountId: "a", platform: "x", displayHandle: "h", displayName: null, identityStatus: "VERIFIED", connectionStatus, credentialHealth: "USABLE", capabilityVersion: null, loginPending: false, lastCollectedAt: null, lastManualEntryAt: null });
const purpose = (overrides: object) => ({ purpose: "POST_METRICS", lastAttemptAt: "2026-12-22T11:00:00Z", lastSuccessAt: "2026-12-22T11:00:00Z", lastOutcome: "SUCCEEDED", lastFailureReason: null, nextRunAt: "2026-12-22T13:00:00Z", lastPlanOutcome: null, inFlight: false, ...overrides });
const status = (overrides: Partial<AccountStatus> = {}, run: object = {}): AccountStatus => ({ accountId: "a", heldUntil: null, lastPostObservationAt: null, lastFollowerObservationAt: null, source: { state: "AVAILABLE", provides: [], missing: [] }, purposes: [purpose(run)], ...overrides });

test("account health: only a working, on-time source reads as collecting", () => {
  assert.equal(healthOf(account("ACTIVE"), status(), NOW).label, "Collecting");
  assert.equal(healthOf(account("ACTIVE"), status({ source: { state: "DISABLED", provides: [], missing: [] } }), NOW).label, "Source turned off");
  assert.equal(healthOf(account("ACTIVE"), status({ heldUntil: "2026-12-22T13:00:00Z" }), NOW).label, "On hold");
  assert.equal(healthOf(account("ACTIVE"), status({ heldUntil: "2026-12-22T11:00:00Z" }), NOW).label, "Collecting");
  const failed = healthOf(account("ACTIVE"), status({}, { lastOutcome: "FAILED", lastFailureReason: "TRANSIENT" }), NOW);
  assert.deepEqual([failed.label, failed.stale, failed.attention], ["Last attempt failed", true, true]);
  assert.equal(healthOf(account("ACTIVE"), status({}, { nextRunAt: "2026-12-22T10:00:00Z" }), NOW).label, "Collection overdue");
  assert.equal(healthOf(account("ACTIVE"), status({}, { lastSuccessAt: null, lastOutcome: null }), NOW).label, "Waiting for the first collection");
  assert.equal(healthOf(account("ACTIVE"), undefined, NOW).label, "Status unavailable");
  // The scheduler keeps moving the next run forward while the allowance is closed, so overdue alone would miss it.
  const old = { lastSuccessAt: "2026-10-01T00:00:00Z", lastAttemptAt: "2026-10-01T00:00:00Z" };
  for (const closed of [healthOf(account("ACTIVE"), status({}, old), NOW, "EXHAUSTED"), healthOf(account("ACTIVE"), status({}, { ...old, lastPlanOutcome: "BUDGET_PAUSED_LIMITS" }), NOW, "AVAILABLE")]) assert.deepEqual([closed.label, closed.stale, closed.attention, closed.refreshable], ["Paused by the usage allowance", true, true, false]);
  assert.equal(healthOf(account("ACTIVE"), status({}, { lastOutcome: "RUNNING" }), NOW).label, "Collecting now");
  assert.equal(healthOf(account("ACTIVE"), status({}, { lastOutcome: "RUNNING", lastAttemptAt: "2026-12-22T01:00:00Z" }), NOW).label, "A run has not finished");
  assert.equal(healthOf(account("ACTIVE"), status({}, { lastOutcome: "PARTIAL" }), NOW).label, "Partly collected");
  assert.deepEqual([healthOf(account("ACTIVE"), status(), NOW, "AVAILABLE").refreshable, healthOf(account("ACTIVE"), status({ heldUntil: "2026-12-22T13:00:00Z" }), NOW).refreshable], [true, false]);
  assert.deepEqual([healthOf(account("ACTIVE"), status(), NOW, "AVAILABLE", true).label, healthOf(account("ACTIVE"), status(), NOW, "AVAILABLE", true).refreshable], ["Paused by the operator", false]);
  assert.equal(healthOf(account("REAUTH_REQUIRED"), status(), NOW).label, "Reconnect required");
  assert.equal(healthOf(account("DISCONNECTED"), status(), NOW).label, "Disconnected");
});

test("ranges are bounded, include the whole end date, and keep the read time while paging", () => {
  assert.deepEqual([selectionFrom({}, NOW).from, selectionFrom({}, NOW).to], ["2026-11-22T12:00:00.000Z", "2026-12-22T12:00:00.000Z"]);
  const custom = selectionFrom({ range: "custom", from: "2026-12-01", to: "2026-12-02" }, NOW);
  assert.deepEqual([custom.from, custom.to, custom.problem], ["2026-12-01T00:00:00.000Z", "2026-12-02T23:59:59.999Z", null]);
  assert.equal(selectionFrom({ range: "custom", from: "2026-12-20", to: "2026-12-30" }, NOW).to, NOW.toISOString());
  for (const params of [{ range: "9999" }, { range: "custom" }, { range: "custom", from: "2026-02-30", to: "2026-03-01" }, { range: "custom", from: "2024-01-01", to: "2026-01-01" }, { range: "custom", from: "2027-01-01", to: "2027-02-01" }]) assert.ok(selectionFrom(params, NOW).problem, JSON.stringify(params));
  const first = selectionFrom({ range: "7", accountId: "a" }, NOW);
  const later = selectionFrom(Object.fromEntries(new URLSearchParams(pageQuery(first, { cursor: "c" }, true))), new Date("2026-12-22T12:09:00Z"));
  assert.deepEqual([later.from, later.to, later.cutoff, later.accountId], [first.from, first.to, first.cutoff, "a"]);
});

test("a correction names what it replaced, approximate values included", () => {
  const exact = (value: string) => ({ value, reason: null, display: null });
  const about = (display: string) => ({ value: null, reason: "APPROXIMATE", display });
  assert.equal(replacedText(exact("1200"), about("1.2K"), String), "about 1.2K");
  assert.equal(replacedText(about("1.3K"), about("1.2K"), String), "about 1.2K");
  assert.equal(replacedText(exact("5"), { value: null, reason: "NOT_RETURNED", display: null }, String), "missing");
  assert.equal(replacedText(exact("5"), exact("5"), String), null);
  assert.equal(replacedText(exact("5"), undefined, String), null);
});

test("very large axis values stay short", () => {
  assert.equal(tickText(1e18, 2.5e17), "1×10¹⁸");
  assert.equal(tickText(7.5e17, 2.5e17), "7.5×10¹⁷");
  assert.equal(tickText(2e12, 1e12), "2T");
});
