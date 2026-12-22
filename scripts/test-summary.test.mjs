import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptyRun, testSummary } from "./test-summary.mjs";

function nodeTest(reporter, source) {
  const directory = mkdtempSync(join(tmpdir(), "irl-summary-"));
  try {
    writeFileSync(join(directory, "sample.test.mjs"), source);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // Set by the outer run; with it the inner one prints no summary.
    return spawnSync(process.execPath, ["--test", ...(reporter ? [`--test-reporter=${reporter}`] : []), "sample.test.mjs"], { cwd: directory, env, encoding: "utf8" }).stdout;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

const SAMPLE = `import test from "node:test"; test("a", () => { console.log("ℹ pass 90\\n# pass 90"); }); test("b", () => {}); test("c", { skip: true }, () => {});`;

for (const reporter of ["spec", "tap", null]) {
  test(`the ${reporter ?? "default"} output of this Node version is counted`, () => {
    const summary = testSummary(nodeTest(reporter, SAMPLE));
    assert.deepEqual(summary, { tests: 3, pass: 2, fail: 0, cancelled: 0, skipped: 1 });
    assert.equal(emptyRun(summary), null);
  });
}

test("colour codes do not hide the summary", () => {
  assert.equal(testSummary(["tests 2", "pass 2", "fail 0", "cancelled 0", "skipped 0"].map((line) => `\u001b[34mℹ ${line}\u001b[39m`).join("\n"))?.pass, 2);
});

test("a run without tests, without a passing test or without a full summary is refused", () => {
  const run = (tests, pass, skipped) => testSummary(`# tests ${tests}\n# pass ${pass}\n# fail 0\n# cancelled 0\n# skipped ${skipped}\n`);
  assert.equal(emptyRun(run(0, 0, 0)), "no test ran");
  assert.equal(emptyRun(run(2, 0, 2)), "no test passed");
  assert.equal(emptyRun(testSummary("")), "no test summary was printed");
  assert.equal(emptyRun(testSummary("ℹ pass 3\n")), "no test summary was printed");
});
