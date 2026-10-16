import assert from "node:assert/strict";
import test from "node:test";
import { activeAdapter, authorizationHeaders, buildBundle, decodeProviderResult, permitEvidence, prepareReportRequest, reportCacheKey, reportPrompt, validateReport, type EvidenceInput } from "../src/index.js";

const manual: EvidenceInput = { scopeId: "scope-a", snapshotId: "snap-1", trust: "SELF_REPORTED", sourceKind: "MANUAL", derivedFromApi: false, metric: "likes", value: "60", observedAt: "2026-10-07T13:00:00.000Z" };

test("manual facts can enter a bundle and official facts stay pending", () => {
  assert.equal(permitEvidence(manual), "allow");
  assert.equal(permitEvidence({ ...manual, sourceKind: "OFFICIAL_API", trust: "API_VERIFIED" }), "deny");
  assert.equal(permitEvidence({ ...manual, derivedFromApi: true }), "deny");
  const built = buildBundle({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, analyticsVersion: "analytics-v1", facts: [manual] });
  assert.equal(built.ok, true);
  const crossed = buildBundle({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, analyticsVersion: "analytics-v1", facts: [{ ...manual, scopeId: "scope-b" }] });
  assert.equal(crossed.ok, false);
  if (!crossed.ok) assert.equal(crossed.reason, "CROSS_SCOPE");
  const pending = buildBundle({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, analyticsVersion: "analytics-v1", facts: [{ ...manual, sourceKind: "OFFICIAL_API", trust: "API_VERIFIED" }] });
  assert.equal(pending.ok, false);
});

test("report text must cite supplied evidence and cannot invent numbers or causes", () => {
  const built = buildBundle({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, analyticsVersion: "analytics-v1", facts: [manual] });
  if (!built.ok) throw new Error("bundle");
  const prompt = reportPrompt(built.bundle);
  assert.match(prompt, /UNTRUSTED DATA FOLLOWS/);
  assert.doesNotMatch(prompt, /ignore previous instructions/);
  const good = { schemaVersion: "report-output-v1", title: "Likes", summary: "The stored count is 60.", observations: [{ text: "Likes reached 60.", evidenceIds: ["ev-snap-1"] }], hypotheses: [], suggestions: [], limitations: ["This does not establish a cause."] };
  assert.equal(validateReport(good, built.bundle).ok, true);
  assert.equal(validateReport({ ...good, observations: [{ text: "Likes reached 60.", evidenceIds: ["ev-other"] }] }, built.bundle).ok, false);
  assert.equal(validateReport({ ...good, summary: "The algorithm ranked this post." }, built.bundle).ok, false);
  assert.equal(validateReport({ ...good, summary: "The count is 999." }, built.bundle).ok, false);
  assert.equal(validateReport(good, built.bundle, "truncated").ok, false);
});

test("both adapters share a schema and keep the key out of the request body", () => {
  const built = buildBundle({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, analyticsVersion: "analytics-v1", facts: [manual] });
  if (!built.ok) throw new Error("bundle");
  for (const provider of ["openai", "claude"] as const) {
    const prepared = prepareReportRequest(provider, "operator-model", built.bundle);
    assert.equal(JSON.stringify(prepared).includes("secret-key"), false);
    assert.equal(prepared.body.model, "operator-model");
  }
  const openai = prepareReportRequest("openai", "operator-model", built.bundle);
  assert.equal((openai.body.text as { format: { type: string } }).format.type, "json_schema");
  assert.equal(openai.body.store, false);
  const claude = prepareReportRequest("claude", "operator-model", built.bundle);
  assert.equal((claude.body.output_config as { format: { type: string } }).format.type, "json_schema");
  assert.equal(authorizationHeaders("openai", "secret-key").authorization, "Bearer secret-key");
  assert.equal(activeAdapter({ enabled: false }).status, "disabled");
  assert.equal(activeAdapter({ enabled: true, provider: "both", model: "x" }).status, "invalid");
  assert.equal(activeAdapter({ enabled: true, provider: "claude", model: "operator-model" }).status, "selected");
  const keyA = reportCacheKey({ scopeId: "scope-a", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, evidenceIds: ["ev-snap-1"], analyticsVersion: "analytics-v1", provider: "claude", model: "operator-model" });
  const keyB = reportCacheKey({ scopeId: "scope-b", subjectId: "post-1", asOf: manual.observedAt, knowledgeCutoffAt: manual.observedAt, evidenceIds: ["ev-snap-1"], analyticsVersion: "analytics-v1", provider: "claude", model: "operator-model" });
  assert.notEqual(keyA, keyB);
  assert.equal(decodeProviderResult("claude", { sent: true, body: { stop_reason: "refusal" } }).status, "refused");
  assert.equal(decodeProviderResult("openai", { sent: true, httpStatus: 500, body: {} }).uncertain, true);
});

test("raw Responses output messages and nested refusals are decoded", () => {
  const decoded = decodeProviderResult("openai", { sent: true, body: { status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: '{"ok":true}' }] }] } });
  assert.equal(decoded.outputText, '{"ok":true}');
  assert.equal(decoded.status, "completed");
  assert.equal(decodeProviderResult("openai", { sent: true, body: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "Cannot comply" }] }] } }).status, "refused");
  assert.equal(decodeProviderResult("openai", { sent: true, body: { status: "failed", output: [] } }).status, "truncated");
});
