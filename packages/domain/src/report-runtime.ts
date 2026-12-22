import type { EvidenceBundle } from "./report-evidence.js";
import { authorizationHeaders, prepareReportRequest, type AiProvider, type PreparedReportRequest, type ProviderRaw } from "./reports.js";

/**
 * Who may call a model, and how. AI_ENABLED alone never dispatches: the operator must also set AI_LIVE_DISPATCH
 * (decision 0019), and the database admission must hold a current rate card and every ceiling.
 */
export type ReportRuntime =
  | { readonly mode: "OFF"; readonly reason: "AI_DISABLED" | "LIVE_DISPATCH_OFF" }
  | { readonly mode: "LIVE" | "FIXTURE"; readonly provider: AiProvider; readonly model: string };
export type ActiveReportRuntime = Extract<ReportRuntime, { provider: AiProvider }>;

type Send = (request: PreparedReportRequest, signal: AbortSignal) => Promise<ProviderRaw>;
// The only way to reach a transport. A copied or hand-built runtime has none, and the API key is not on the object.
const TRANSPORTS = new WeakMap<ReportRuntime, Send>();
const ENDPOINT: Record<AiProvider, string> = { openai: "https://api.openai.com/v1/responses", claude: "https://api.anthropic.com/v1/messages" };
/** Failures before a connection exists. Every other failure may have reached the provider. */
const NOT_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

/** Whole seconds only. A date or anything else is ignored, and the queue's own spacing applies. */
const retryAfter = (value: string | null): number | null => value !== null && /^\d{1,6}$/.test(value.trim()) ? Number(value) : null;

function liveTransport(provider: AiProvider, apiKey: string): Send {
  return async (request, signal) => {
    if (request.provider !== provider || request.url !== ENDPOINT[provider]) return { delivery: "NOT_SENT" };
    try {
      const response = await fetch(request.url, { method: "POST", headers: authorizationHeaders(provider, apiKey), body: JSON.stringify(request.body), redirect: "error", signal });
      const text = await response.text();
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { /* An unreadable body is a malformed answer, not an unsent request. */ }
      return { delivery: "ANSWERED", httpStatus: response.status, body, requestId: response.headers.get(provider === "claude" ? "request-id" : "x-request-id"), retryAfterSeconds: retryAfter(response.headers.get("retry-after")) };
    } catch (error) {
      const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
      return { delivery: typeof cause?.code === "string" && NOT_CONNECTED.has(cause.code) ? "NOT_SENT" : "UNKNOWN" };
    }
  };
}

/** The only runtime production code builds. It takes configuration, never a transport, so no fixture can enter it. */
export function productionReportRuntime(config: { aiEnabled: boolean; aiLiveDispatch: boolean; aiProvider?: AiProvider; aiModel?: string; aiApiKey?: string }): ReportRuntime {
  if (!config.aiEnabled || !config.aiProvider || !config.aiModel || !config.aiApiKey) return Object.freeze({ mode: "OFF", reason: "AI_DISABLED" });
  if (config.aiLiveDispatch !== true) return Object.freeze({ mode: "OFF", reason: "LIVE_DISPATCH_OFF" });
  const runtime: ReportRuntime = Object.freeze({ mode: "LIVE", provider: config.aiProvider, model: config.aiModel });
  TRANSPORTS.set(runtime, liveTransport(config.aiProvider, config.aiApiKey));
  return runtime;
}

const inProduction = (): boolean => process.env.NODE_ENV === "production";

/** A test transport. It cannot be built or used in a production process, whatever the configuration says. */
export function fixtureReportRuntime(input: { provider: AiProvider; model: string; respond: Send }): ReportRuntime {
  if (inProduction()) throw new Error("fixture report transports are not allowed in production");
  const runtime: ReportRuntime = Object.freeze({ mode: "FIXTURE", provider: input.provider, model: input.model });
  TRANSPORTS.set(runtime, input.respond);
  return runtime;
}

export function canDispatch(runtime: ReportRuntime): runtime is ActiveReportRuntime {
  return runtime.mode !== "OFF" && TRANSPORTS.has(runtime) && !(runtime.mode === "FIXTURE" && inProduction());
}

/** One call, no retry. It never throws: a failure is described by how far the request may have got. */
export async function dispatchReport(runtime: ReportRuntime, request: PreparedReportRequest, signal?: AbortSignal): Promise<ProviderRaw> {
  const send = canDispatch(runtime) ? TRANSPORTS.get(runtime) : undefined;
  if (!send || signal?.aborted) return { delivery: "NOT_SENT" };
  const deadline = AbortSignal.timeout(request.deadlineMs);
  try { return await send(request, signal ? AbortSignal.any([signal, deadline]) : deadline); }
  catch { return { delivery: "UNKNOWN" }; }
}

export interface RateCard { version: string; inputMicrosPerMillionTokens: bigint; outputMicrosPerMillionTokens: bigint }
export interface AttemptEstimate { tokens: bigint; costMicros: bigint }

/** Provider-added text (format instructions, schema keys) that is billed as input but not in the request body. */
const ADDED_INPUT_TOKENS = 4096;

export function usageCostMicros(card: RateCard, usage: { inputTokens: number; outputTokens: number }): bigint {
  const raw = BigInt(usage.inputTokens) * card.inputMicrosPerMillionTokens + BigInt(usage.outputTokens) * card.outputMicrosPerMillionTokens;
  return (raw + 999_999n) / 1_000_000n;
}

/** What even the smallest report must be able to reserve. Below this, every request would be refused. */
export function smallestReservation(runtime: { provider: AiProvider; model: string }, card: RateCard): AttemptEstimate {
  const empty = { subject: { type: "post", postId: "" }, facts: [], limitations: [], latestObservedAt: null } as unknown as EvidenceBundle;
  return maximumUsage(prepareReportRequest(runtime.provider, runtime.model, empty), card);
}

/** The most one attempt can use: a token is at least one byte of the request, and thinking counts as output. */
export function maximumUsage(request: PreparedReportRequest, card: RateCard): AttemptEstimate {
  const inputTokens = Buffer.byteLength(JSON.stringify(request.body)) + ADDED_INPUT_TOKENS;
  const outputTokens = Number(request.body.max_output_tokens ?? request.body.max_tokens);
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 1) throw new Error("a report request needs an output limit");
  return { tokens: BigInt(inputTokens + outputTokens), costMicros: usageCostMicros(card, { inputTokens, outputTokens }) };
}
