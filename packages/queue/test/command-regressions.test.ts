import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { parseJobCommand } from "../src/index.js";
const valid = { operationId: randomUUID(), scopeId: randomUUID(), kind: "COLLECT_POST_METRICS" };
for (const extra of [{ access_token: "secret" }, { credentials: { token: "secret" } }, { cookie: "session" }, { Authorization: "secret" }, { unexpected: "field" }]) {
  test(`queue rejects unapproved payload field ${Object.keys(extra)[0]}`, () => { assert.throws(() => parseJobCommand({ ...valid, ...extra })); });
}
test("queue generation fences reject unsafe or out-of-range integers", () => {
  for (const generation of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, 2147483648]) assert.throws(() => parseJobCommand({ ...valid, generation }));
  assert.equal(parseJobCommand({ ...valid, generation: 1 }).generation, 1);
});
