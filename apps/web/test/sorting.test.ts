import assert from "node:assert/strict";
import test from "node:test";
import { METRICS } from "../lib/analytics.ts";
import { postQuery, postViewFrom, sortOptions } from "../lib/sorting.ts";

test("the address gives a sort, order, platform and search, and anything unknown falls back", () => {
  assert.deepEqual(postViewFrom({}, ["x"]), { sort: "published", order: "desc", platform: null, search: "" });
  assert.deepEqual(postViewFrom({ sort: "growth.likes", order: "asc", platform: "x", q: "  launch " }, ["x"]), { sort: "growth.likes", order: "asc", platform: "x", search: "launch" });
  assert.deepEqual(postViewFrom({ sort: "score", order: "up", platform: "reddit", q: ["a", "b"] }, ["x"]), { sort: "published", order: "desc", platform: null, search: "" });
  assert.equal(postViewFrom({ q: "x".repeat(300) }, []).search.length, 200);
  assert.deepEqual(postQuery(postViewFrom({}, [])), { sort: null, order: null, platform: null, q: null });
});

test("every stored count can be sorted by its value and by its growth", () => {
  const values = sortOptions("x").flatMap((group) => group.options.map((option) => option.value));
  assert.deepEqual(values, ["published", "engagement_rate", ...METRICS, ...METRICS.map((metric) => `growth.${metric}`)]);
  assert.ok(sortOptions("instagram").some((group) => group.options.some((option) => option.label === "Comments")));
});
