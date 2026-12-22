import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { REPORT_OUTPUT_TOKENS, canDispatch, dispatchReport, fixtureReportRuntime, maximumUsage, prepareReportRequest, productionReportRuntime, usageCostMicros, type ReportRuntime } from "../src/index.js";
import { bundle, claudeBody } from "./report-fixture.js";

const live = { aiEnabled: true, aiLiveDispatch: true, aiProvider: "claude" as const, aiModel: "model-a", aiApiKey: "secret-key" };
const request = prepareReportRequest("claude", "model-a", bundle());
const originalFetch = globalThis.fetch, originalEnv = process.env.NODE_ENV;
afterEach(() => { globalThis.fetch = originalFetch; if (originalEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalEnv; });
/** Replaces the network. No test in this file can reach a real address. */
function stub(respond: (url: string, init: RequestInit) => Promise<Response>): Array<{ url: string; init: RequestInit }> {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init: init! }); return respond(String(url), init!); };
  return calls;
}
const failing = (code?: string) => async () => { throw Object.assign(new TypeError("fetch failed"), { cause: code ? { code } : undefined }); };

test("live dispatch needs its own switch and a full configuration", async () => {
  const calls = stub(async () => Response.json(claudeBody("{}")));
  const off: Array<[Parameters<typeof productionReportRuntime>[0], string]> = [
    [{ ...live, aiLiveDispatch: false }, "LIVE_DISPATCH_OFF"], [{ ...live, aiLiveDispatch: "true" as unknown as boolean }, "LIVE_DISPATCH_OFF"], [{ ...live, aiLiveDispatch: undefined as unknown as boolean }, "LIVE_DISPATCH_OFF"],
    [{ ...live, aiEnabled: false }, "AI_DISABLED"], [{ ...live, aiApiKey: "" }, "AI_DISABLED"], [{ aiEnabled: true, aiLiveDispatch: true }, "AI_DISABLED"],
  ];
  for (const [config, reason] of off) {
    const runtime = productionReportRuntime(config);
    assert.deepEqual(runtime, { mode: "OFF", reason });
    assert.deepEqual(await dispatchReport(runtime, request), { delivery: "NOT_SENT" });
  }
  const copied = { ...productionReportRuntime(live) } as ReportRuntime;
  assert.equal(canDispatch(copied), false, "a copied runtime has no transport");
  assert.deepEqual(await dispatchReport(copied, request), { delivery: "NOT_SENT" });
  assert.equal(calls.length, 0);
});

test("a live call goes once to the fixed address, with the key in a header only", async () => {
  const runtime = productionReportRuntime(live);
  assert.equal(JSON.stringify(runtime).includes("secret-key"), false);
  const calls = stub(async () => Response.json(claudeBody("{}"), { headers: { "request-id": "req_9" } }));
  const raw = await dispatchReport(runtime, request);
  assert.ok(raw.delivery === "ANSWERED");
  assert.deepEqual([raw.httpStatus, raw.requestId], [200, "req_9"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.anthropic.com/v1/messages");
  assert.equal((calls[0]!.init.headers as Record<string, string>)["x-api-key"], "secret-key");
  assert.equal(calls[0]!.init.redirect, "error");
  assert.equal(String(calls[0]!.init.body).includes("secret-key"), false);
  // Another address or provider is refused without a call.
  assert.deepEqual(await dispatchReport(runtime, { ...request, url: "https://example.com/v1/messages" }), { delivery: "NOT_SENT" });
  assert.deepEqual(await dispatchReport(runtime, prepareReportRequest("openai", "model-a", bundle())), { delivery: "NOT_SENT" });
  assert.equal(calls.length, 1);
});

test("only a failure before a connection counts as not sent", async () => {
  const runtime = productionReportRuntime(live);
  for (const [code, delivery] of [["ENOTFOUND", "NOT_SENT"], ["ECONNREFUSED", "NOT_SENT"], ["UND_ERR_CONNECT_TIMEOUT", "NOT_SENT"], ["ECONNRESET", "UNKNOWN"], ["UND_ERR_HEADERS_TIMEOUT", "UNKNOWN"], [undefined, "UNKNOWN"]] as const) {
    const calls = stub(failing(code));
    assert.deepEqual(await dispatchReport(runtime, request), { delivery }, String(code));
    assert.equal(calls.length, 1, "no hidden retry");
  }
  stub(async () => new Response("not json", { status: 200 }));
  assert.deepEqual(await dispatchReport(runtime, request), { delivery: "ANSWERED", httpStatus: 200, body: null, requestId: null, retryAfterSeconds: null });
  for (const [header, seconds] of [["30", 30], ["Wed, 21 Oct 2026 07:28:00 GMT", null], ["-1", null]] as const) {
    stub(async () => new Response("{}", { status: 429, headers: { "retry-after": header } }));
    const raw = await dispatchReport(runtime, request);
    assert.equal(raw.delivery === "ANSWERED" && raw.retryAfterSeconds, seconds);
  }
  // A real request holds a socket open. The timer stands in for it: the deadline alone does not keep Node 22 running.
  stub((_, init) => new Promise((_resolve, reject) => {
    const socket = setInterval(() => undefined, 1000);
    init.signal!.addEventListener("abort", () => { clearInterval(socket); reject(init.signal!.reason as Error); });
  }));
  assert.deepEqual(await dispatchReport(runtime, { ...request, deadlineMs: 20 }), { delivery: "UNKNOWN" }, "a deadline after sending is uncertain");
});

test("fixture transports cannot be built, or used if built earlier, in production", async () => {
  let used = 0;
  const input = { provider: "claude" as const, model: "m", respond: async () => { used += 1; return { delivery: "NOT_SENT" as const }; } };
  const earlier = fixtureReportRuntime(input);
  process.env.NODE_ENV = "production";
  assert.throws(() => fixtureReportRuntime(input), /not allowed in production/);
  assert.equal(canDispatch(earlier), false);
  assert.deepEqual(await dispatchReport(earlier, request), { delivery: "NOT_SENT" });
  assert.equal(used, 0);
  // No shipped entry point names the fixture factory.
  const root = new URL("../../../../", import.meta.url);
  for (const file of ["apps/worker/src/main.ts", "apps/api/src/main.ts", "apps/api/src/app.module.ts", "apps/api/src/analytics.controller.ts", "packages/queue/src/reports.ts", "packages/config/src/operator-config.ts"]) assert.doesNotMatch(readFileSync(new URL(file, root), "utf8"), /fixtureReportRuntime/, file);
});

test("the reservation is an upper bound in whole micro-dollars", () => {
  const card = { version: "v", inputMicrosPerMillionTokens: 3_000_000n, outputMicrosPerMillionTokens: 15_000_000n };
  assert.equal(usageCostMicros(card, { inputTokens: 1, outputTokens: 0 }), 3n);
  assert.equal(usageCostMicros({ ...card, inputMicrosPerMillionTokens: 1n }, { inputTokens: 1, outputTokens: 0 }), 1n, "rounded up, never to zero");
  assert.equal(usageCostMicros(card, { inputTokens: 1000, outputTokens: 200 }), 6000n);
  for (const provider of ["openai", "claude"] as const) {
    const prepared = prepareReportRequest(provider, "model-a", bundle());
    const bytes = BigInt(Buffer.byteLength(JSON.stringify(prepared.body)));
    const most = maximumUsage(prepared, card);
    assert.ok(most.tokens >= bytes + BigInt(REPORT_OUTPUT_TOKENS));
    assert.ok(most.costMicros > BigInt(REPORT_OUTPUT_TOKENS) * 15n);
    assert.throws(() => maximumUsage({ ...prepared, body: { ...prepared.body, max_output_tokens: undefined, max_tokens: undefined } }, card));
  }
});
