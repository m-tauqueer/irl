import assert from "node:assert/strict";
import test from "node:test";
import { classifyOperationalError, connectionLossLogger, formatLog } from "../src/index.js";

test("timeout, retry, and startup failures stay classified and sanitized", () => {
  assert.equal(classifyOperationalError(new Error("connect ETIMEDOUT")), "TIMEOUT");
  assert.equal(classifyOperationalError(new Error("429 temporary")), "TRANSIENT");
  assert.equal(classifyOperationalError(new Error("the database system is starting up")), "TRANSIENT");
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

test("a lost connection and a refused background query are reported apart, once each, without their text", (context) => {
  const lines: string[] = [];
  context.mock.method(process.stdout, "write", (line: string) => { lines.push(line); return true; });
  // pg-boss reports plain objects; two reporters share one limit per process.
  connectionLossLogger("worker")({ message: "Connection terminated unexpectedly", queue: "secret-queue" });
  connectionLossLogger("worker")(new Error("connect ECONNREFUSED 127.0.0.1:5432"));
  connectionLossLogger("worker")(new Error("permission denied for table job"));
  context.mock.restoreAll();
  assert.deepEqual(lines.map((line) => { const { outcome, errorClass, message } = JSON.parse(line); return [outcome, errorClass, message]; }), [["connection_lost", "TRANSIENT", "Error"], ["database_error", "PERMANENT", "Error"]]);
});
