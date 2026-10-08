import assert from "node:assert/strict";
import test from "node:test";
import { classifyOperationalError, formatLog } from "../src/index.js";

test("timeout, retry, and startup failures stay classified and sanitized", () => {
  assert.equal(classifyOperationalError(new Error("connect ETIMEDOUT")), "TIMEOUT");
  assert.equal(classifyOperationalError(new Error("429 temporary")), "TRANSIENT");
  assert.equal(classifyOperationalError(new Error("ECONNREFUSED during startup")), "STARTUP");

  const line = formatLog({
    service: "worker",
    operationId: "11111111-1111-4111-8111-111111111111",
    scopeId: "22222222-2222-4222-8222-222222222222",
    outcome: "failed",
    errorClass: "TIMEOUT",
    message: "database postgresql://irl:irl_local_test@127.0.0.1:5433/irl timed out Bearer abcdef",
  });
  assert.equal(line.includes("irl_local_test"), false);
  assert.equal(line.includes("abcdef"), false);
  assert.match(line, /TIMEOUT/);
  assert.match(line, /11111111-1111-4111-8111-111111111111/);
  assert.match(line, /22222222-2222-4222-8222-222222222222/);
});
