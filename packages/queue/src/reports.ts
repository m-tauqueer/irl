import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { REPORT_DEADLINE_MS, decodeProviderResult, dispatchReport, type AiProvider, type ReportRuntime, type ReportSubject } from "@ca/domain";
import { abandonReportRequest, acceptReportRequest, beginReportAttempt, finishReportAttempt, lockReports, recoverReportAttempts, type ReportTicket } from "@ca/identity";
import { REPORT_QUEUE, PermanentJobError, TransientJobError, type JobCommand, type JobKind } from "./command.js";
import { deterministicOperationId } from "./refresh.js";
import { enqueueWithin, type JobHandler } from "./worker.js";

/** Longer than a call and its recording, so a live call is never delivered to a second worker. */
const JOB_EXPIRY_SECONDS = 300;
/** About 15 s, 30 s, 1, 2 and 4 minutes: long enough to outlast a busy ceiling or a provider's pause. */
const RETRY = { limit: 5, delaySeconds: 15, maxDelaySeconds: 300 };
/** A stopping worker lets a call finish, because an aborted one stays charged in full. */
export const REPORT_SHUTDOWN_MS = REPORT_DEADLINE_MS + 30_000;

/**
 * Accepts a report request: it is replayed, answered from a stored report, joined to the same work in flight, or
 * admitted and queued in one transaction. Nothing is sent to a model here.
 */
export async function requestReport(
  pool: pg.Pool,
  queue: PgBoss | (() => Promise<PgBoss>),
  input: { actorUserId: string; scopeId: string; subject: ReportSubject; requestIdentity: string; runtime: ReportRuntime; now?: Date },
): Promise<ReportTicket & { dispatched: false }> {
  if (typeof input.requestIdentity !== "string" || !/^[A-Za-z0-9._:-]{1,96}$/.test(input.requestIdentity)) throw new ContractError("VALIDATION_ERROR");
  const operationId = deterministicOperationId(JSON.stringify(["report", input.scopeId, input.actorUserId, input.requestIdentity]));
  const accept = { actorUserId: input.actorUserId, scopeId: input.scopeId, operationId, subject: input.subject, runtime: input.runtime, now: input.now ?? new Date() };
  // Every refusal that needs no counting comes first, so a disabled or blocked request never opens the queue.
  await withTransaction(pool, (client) => acceptReportRequest(client, accept, { reserve: false }));
  const boss = typeof queue === "function" ? await queue() : queue;
  return withTransaction(pool, async (client) => {
    await lockReports(client);
    await settleLostReports(client, accept.now);
    const { job, ...ticket } = await acceptReportRequest(client, accept, { reserve: true });
    if (job) {
      await enqueueWithin(boss, client, { operationId, scopeId: input.scopeId, kind: "GENERATE_ANALYSIS", accountId: job.accountId, runId: ticket.requestId!, generation: job.generation, actorUserId: input.actorUserId },
        { expireInSeconds: JOB_EXPIRY_SECONDS, retry: RETRY });
    }
    return { ...ticket, dispatched: false as const };
  });
}

/** Settles expired attempts, then closes requests whose queue job no longer exists. The caller holds lockReports. */
export async function settleLostReports(client: pg.PoolClient, now: Date): Promise<{ released: number; uncertain: number; closed: number }> {
  const recovered = await recoverReportAttempts(client, now);
  const queue = await client.query<{ present: string | null }>("SELECT to_regclass('pgboss.job')::text AS present");
  if (!queue.rows[0]?.present) return { ...recovered, closed: 0 };
  const lost = await client.query<{ id: string; scope_id: string }>(
    `SELECT id, scope_id FROM report_requests WHERE state IN ('QUEUED', 'RUNNING') AND NOT EXISTS (
       SELECT 1 FROM pgboss.job WHERE job.name = $1 AND job.singleton_key = report_requests.scope_id::text || ':' || report_requests.operation_id::text AND job.state IN ('created', 'retry', 'active'))`,
    [REPORT_QUEUE],
  );
  for (const row of lost.rows) await abandonReportRequest(client, { requestId: row.id, scopeId: row.scope_id, code: "WORKER_FAILED", now });
  return { ...recovered, closed: lost.rowCount ?? 0 };
}

export interface ReportWorkerOptions {
  pool: pg.Pool;
  /** Production passes productionReportRuntime(config). */
  runtime: ReportRuntime;
  allowedHostedDomains?: string[];
  clock?: () => Date;
}

/** Records a paid answer even when the database fails for a moment. The answer exists only in this process. */
async function record<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await work(); }
    catch (error) {
      if (error instanceof ContractError || attempt >= 6) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
}

export function reportHandlers(options: ReportWorkerOptions): Partial<Record<JobKind, JobHandler>> {
  const clock = options.clock ?? (() => new Date());
  return {
    GENERATE_ANALYSIS: async (command, context) => {
      if (!command.runId || !command.actorUserId) throw new PermanentJobError();
      const attempt = () => ({ requestId: command.runId!, scopeId: command.scopeId, runtime: options.runtime, ...(options.allowedHostedDomains ? { allowedHostedDomains: options.allowedHostedDomains } : {}), now: clock() });
      const started = await beginReportAttempt(options.pool, attempt());
      if (started.action === "DONE") return;
      if (started.action === "WAIT") throw new TransientJobError();
      const raw = await dispatchReport(options.runtime, started.prepared, context.signal);
      const decoded = decodeProviderResult(started.prepared.provider as AiProvider, raw);
      const finished = await record(() => finishReportAttempt(options.pool, { ...attempt(), reservationId: started.reservationId, decoded, mayRetry: context.retryCount < context.retryLimit }));
      if (finished.state === "QUEUED") throw new TransientJobError();
    },
  };
}

/** Called when a job ended for good without its handler finishing, for example because the requester lost access. */
export function reportFailures(options: Pick<ReportWorkerOptions, "pool" | "clock">): Partial<Record<JobKind, (command: JobCommand, error: unknown) => Promise<void>>> {
  return {
    GENERATE_ANALYSIS: async (command, error) => {
      if (!command.runId) return;
      const lostAccess = error instanceof ContractError && ["FORBIDDEN_SCOPE", "INSUFFICIENT_ROLE", "UNAUTHENTICATED"].includes(error.code);
      await withTransaction(options.pool, async (client) => {
        await lockReports(client);
        await abandonReportRequest(client, { requestId: command.runId!, scopeId: command.scopeId, code: lostAccess ? "ACCESS_LOST" : "WORKER_FAILED", now: options.clock?.() ?? new Date() });
      });
    },
  };
}

/** Periodic recovery in the worker process, so a crash never leaves a report "running". */
export function startReportSweeper(options: { pool: pg.Pool; intervalMs: number; clock?: () => Date }): { stop(): Promise<void> } {
  let running: Promise<unknown> = Promise.resolve();
  const sweep = () => { running = withTransaction(options.pool, async (client) => { await lockReports(client); await settleLostReports(client, options.clock?.() ?? new Date()); }).catch(() => undefined); };
  sweep();
  const timer = setInterval(sweep, options.intervalMs);
  return { stop: async () => { clearInterval(timer); await running; } };
}
