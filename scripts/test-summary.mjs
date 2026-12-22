const KEYS = ["tests", "pass", "fail", "cancelled", "skipped"];

/**
 * Reads the closing summary of one `node --test` run: `ℹ pass 3` from the spec reporter, `# pass 3` from TAP, which
 * Node 22 prints when the output is not a terminal. The last value counts, because a test may print such a line itself.
 * Null when there is no complete summary.
 */
export function testSummary(output) {
  const summary = {};
  for (const [, key, value] of output.replace(/\u001b\[[0-9;]*m/g, "").matchAll(/^(?:ℹ|#) (tests|pass|fail|cancelled|skipped) (\d+)\r?$/gm)) summary[key] = Number(value);
  return KEYS.every((key) => key in summary) ? summary : null;
}

/** Why a test command that exited with 0 still proves nothing, or null. */
export function emptyRun(summary) {
  if (!summary) return "no test summary was printed";
  if (summary.tests === 0) return "no test ran";
  if (summary.pass === 0) return "no test passed";
  return null;
}
