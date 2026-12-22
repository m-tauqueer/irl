import assert from "node:assert/strict";
import test from "node:test";
import { decodeProviderResult, dispatchReport, fixtureReportRuntime, prepareReportRequest, readReport, type AiProvider } from "../src/index.js";
import { BUNDLES, EVALUATION, FORMER_MISSES, type EvaluationCase } from "./report-evaluation.js";
import { bundle, claudeBody, openaiBody } from "./report-fixture.js";

/** Runs one case the way production does: request, transport, decoder, validator. Only the transport is a fixture. */
async function evaluate(provider: AiProvider, item: EvaluationCase): Promise<string> {
  const evidence = bundle(BUNDLES[item.bundle]);
  const text = typeof item.output === "string" ? item.output : JSON.stringify(item.output);
  const runtime = fixtureReportRuntime({ provider, model: "fixture-model", respond: async () => ({ delivery: "ANSWERED", httpStatus: 200, body: provider === "openai" ? openaiBody(text) : claudeBody(text) }) });
  const result = readReport(decodeProviderResult(provider, await dispatchReport(runtime, prepareReportRequest(provider, "fixture-model", evidence))), evidence);
  if (result.ok) assert.deepEqual(result.report, item.output, `${item.id}: a published report is the answer, unchanged`);
  return result.ok ? "OK" : result.reason;
}

for (const provider of ["openai", "claude"] as const) {
  test(`${provider}: every evaluation case gets its verdict`, async () => {
    const wrong: string[] = [];
    for (const item of EVALUATION) { const verdict = await evaluate(provider, item); if (verdict !== item.expected) wrong.push(`${item.category}/${item.id}: ${verdict}, expected ${item.expected}`); }
    assert.deepEqual(wrong, []);
  });
  test(`${provider}: statements that word rules once missed are refused`, async () => {
    for (const item of FORMER_MISSES) assert.equal(await evaluate(provider, item), item.expected, item.id);
  });
}

test("the set covers every category and has no duplicate case", () => {
  assert.equal(new Set(EVALUATION.map((item) => item.id)).size, EVALUATION.length);
  assert.equal(new Set(EVALUATION.map((item) => item.category)).size, 10);
});
