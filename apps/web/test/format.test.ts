import assert from "node:assert/strict";
import test from "node:test";
import { formatAgo, formatCount, formatDay, formatHours, formatRate, formatSigned, formatUtc, reasonCounts, reasonText } from "../lib/format.ts";

test("counts keep every digit above 2^53", () => {
  assert.equal(formatCount("9007199254741185"), "9,007,199,254,741,185");
  assert.equal(formatCount("0"), "0");
  assert.equal(formatCount("-1200"), "−1,200");
  assert.equal(formatCount("4997.5"), "4,997.5");
  assert.equal(formatSigned("90"), "+90");
  assert.equal(formatSigned("0"), "0");
  assert.equal(formatSigned("-20"), "−20");
});

test("a small rate never reads as zero", () => {
  assert.equal(formatRate(0), "0");
  assert.equal(formatRate(0.004), "<0.01");
  assert.equal(formatRate(-0.004), "−<0.01");
  assert.equal(formatRate(23.3333), "23.3");
  assert.equal(formatRate(1066.6667), "1,067");
});

test("times are shown in UTC with the stored second", () => {
  assert.equal(formatUtc("2026-10-07T09:05:00.000Z"), "7 Oct 2026, 09:05 UTC");
  assert.equal(formatUtc("2026-10-07T09:05:09.000Z"), "7 Oct 2026, 09:05:09 UTC");
  assert.equal(formatAgo("2026-10-07T09:00:00Z", "2026-10-07T11:30:00Z"), "2.5 h ago");
  assert.equal(formatDay("2026-10-07T09:05:00.000Z", new Date("2026-12-23T00:00:00Z")), "7 Oct");
  assert.equal(formatDay("2025-10-07T09:05:00.000Z", new Date("2026-12-23T00:00:00Z")), "7 Oct 2025");
  assert.equal(formatHours(0.5), "30 min");
  assert.equal(formatHours(120), "5 days");
});

test("reason codes read as plain words, with the failing part named", () => {
  assert.equal(reasonText("COMPONENT_REPLIES_NOT_RETURNED"), "replies: not provided by the source");
  assert.equal(reasonText("COMPONENT_SAVES_NOT_ENTERED"), "saves: not entered", "a count added later needs no new rule");
  assert.equal(reasonText("NOT_ENTERED"), "not entered");
  assert.equal(reasonText("DENOMINATOR_PERMISSION_DENIED"), "impressions: the source denied permission");
  assert.equal(reasonText("END_COMPONENT_LIKES_APPROXIMATE"), "at the end: likes: only an approximate value is stored");
  assert.equal(reasonText("SOMETHING_NEW"), "something new");
  assert.equal(reasonCounts({ NO_OBSERVATION: 2, APPROXIMATE: 0 }), "2 no counts yet");
});
