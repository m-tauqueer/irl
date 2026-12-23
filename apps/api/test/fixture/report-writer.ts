import type pg from "pg";
import { fixtureReportRuntime, type OfferedSentences, type PreparedReportRequest, type ProviderRaw } from "@ca/domain";
import { reportHandlers } from "@ca/queue";

type Fact = { evidenceId: string; kind: string; metric: string; status: string; direction: string | null };
const NAME: Record<string, string> = { likes: "Likes", replies: "Replies", reposts: "Reposts", impressions: "Impressions", core_engagements: "Core engagements" };
const answered = (report: unknown): ProviderRaw => ({ delivery: "ANSWERED", httpStatus: 200, requestId: "req_fixture", body: { type: "message", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(report) }], usage: { input_tokens: 1800, output_tokens: 240 } } });

type Offered = { text: string; evidenceIds: string[] };
/** Builds a report from the sentences in the request, as a model that follows the instructions would. No model is involved. */
function write(request: PreparedReportRequest): ProviderRaw {
  const { facts, sentences } = JSON.parse((request.body as { messages: Array<{ content: string }> }).messages[0]!.content) as { facts: Fact[]; sentences: OfferedSentences };
  const first = facts.find((fact) => fact.status === "AVAILABLE" && NAME[fact.metric])!;
  const rest: Offered[] = [...sentences.findings, ...sentences.gaps];
  return answered({
    summary: { text: `${NAME[first.metric]} are stored here.`, evidenceIds: [first.evidenceId] },
    observations: rest.slice(0, 6), hypotheses: sentences.hypotheses.length > 0 ? sentences.hypotheses : [{ text: "The time of posting may have played a part.", limitation: "The effect of the time of posting was not measured.", evidenceIds: [first.evidenceId] }],
    suggestions: sentences.suggestions.slice(0, 3), limitations: sentences.limitations,
  });
}

/**
 * The browser journeys' model. A queued report waits until a journey runs it, so "queued", "being written" and
 * "failed" can each be looked at. `hold` keeps the call open until `release`.
 */
export function reportWriter(pool: pg.Pool) {
  let mode = "ok", count = 0;
  let release: () => void = () => undefined;
  const runtime = fixtureReportRuntime({
    provider: "claude", model: "fixture-model",
    respond: async (request) => {
      count += 1;
      if (mode === "hold") await new Promise<void>((resolve) => { release = resolve; });
      if (mode === "lost") return { delivery: "UNKNOWN" };
      if (mode === "number") return answered({ summary: { text: "Likes reached 9999.", evidenceIds: ["E1"] }, observations: [{ text: "A reading is stored.", evidenceIds: ["E1"] }], hypotheses: [], suggestions: [], limitations: [] });
      return write(request);
    },
  });
  const handler = reportHandlers({ pool, runtime }).GENERATE_ANALYSIS!;
  /** Delivers every queued report once, as the worker would. */
  async function run(next: string): Promise<{ delivered: number }> {
    mode = next;
    const queued = await pool.query<{ id: string; scope_id: string; operation_id: string; account_id: string; account_generation: number; requested_by_user_id: string }>("SELECT id, scope_id, operation_id, account_id, account_generation, requested_by_user_id FROM report_requests WHERE state = 'QUEUED' ORDER BY created_at");
    for (const row of queued.rows) {
      const work = handler({ operationId: row.operation_id, scopeId: row.scope_id, kind: "GENERATE_ANALYSIS", accountId: row.account_id, runId: row.id, generation: row.account_generation, actorUserId: row.requested_by_user_id }, { retryCount: 0, retryLimit: 5, signal: new AbortController().signal }).catch(() => undefined);
      if (next !== "hold") await work;
    }
    return { delivered: queued.rows.length };
  }
  return { runtime, run, calls: () => ({ count }), release: () => { release(); return { ok: true }; } };
}
