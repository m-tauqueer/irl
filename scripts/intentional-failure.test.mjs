import assert from "node:assert/strict";
import test from "node:test";

test("representative fixture fails on purpose", () => {
  assert.equal(1, 2);
});
