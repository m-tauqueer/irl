import assert from "node:assert/strict";
import test from "node:test";
import { countersFor } from "@ca/contracts/post-metrics";
import { INSTAGRAM_METRIC_HELP, INSTAGRAM_UNSUPPORTED, metricLabel } from "../lib/instagram.ts";

test("Instagram labels do not change other platforms, and impressions cannot be entered", () => {
  assert.equal(metricLabel("instagram", "replies"), "Comments");
  assert.equal(metricLabel("linkedin", "replies"), "Comments");
  assert.equal(metricLabel("linkedin", "impressions"), "Impressions");
  assert.equal(metricLabel("x", "replies"), "Replies");
  assert.equal(metricLabel("x", "impressions"), "Impressions");
  assert.ok(!(countersFor("instagram") as string[]).includes("impressions"));
  // Every count that can be entered is explained, and nothing is said to be enterable that is not.
  assert.deepEqual(INSTAGRAM_METRIC_HELP.filter((item) => item.stored).map((item) => item.label).sort(), countersFor("instagram").map((name) => metricLabel("instagram", name)).sort());
});

test("Instagram help states what is estimated, unique, incomparable and unsupported", () => {
  const help = (start: string) => INSTAGRAM_METRIC_HELP.find((item) => item.label.startsWith(start))!;
  assert.match(help("Views").help, /Not the same as X impressions/);
  for (const name of ["Reach", "Viewers"]) { assert.match(help(name).label, /estimated/); assert.match(help(name).help, /Unique accounts.*do not add up/); }
  const all = INSTAGRAM_UNSUPPORTED.join(" ");
  for (const word of [/Automatic collection/, /before the first reading/, /demographics/, /Stories/]) assert.match(all, word);
});
