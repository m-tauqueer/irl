import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { PgBoss, type ConstructorOptions, type JobWithMetadata } from "pg-boss";
import { ContractError, SchemaError } from "@ca/contracts";
import { openPool, withTransaction } from "@ca/database";
import { authorize } from "@ca/identity";
import { classifyOperationalError, connectionLossLogger, writeLog } from "@ca/observability";
import { COMMAND_QUEUE, REPORT_QUEUE, queueOf, PermanentJobError, parseJobCommand, type JobCommand, type JobKind } from "./command.js";

const RETRY_LIMIT = 3;

export interface JobContext {
  /** pg-boss retry count for this delivery; 0 on the first delivery. */
  retryCount: number;
  retryLimit: number;
  signal: AbortSignal;
}

export type JobHandler = (command: JobCommand, context: JobContext) => Promise<void>;

export interface QueueRuntime {
  shutdown(options?: { graceful?: boolean; /** How long a job in progress may finish before it is aborted. */ timeoutMs?: number }): Promise<void>;
}

export interface EnqueueOptions {
  expireInSeconds?: number;
  /** In-flight jobs with the same key in a scope coalesce; see application_jobs_inflight_coalesce_key. */
  coalesceKey?: string;
  startAfter?: Date;
  /** Spacing of retries; the default suits short provider calls. */
  retry?: { limit: number; delaySeconds: number; maxDelaySeconds: number };
}

/** pg-boss reports lost connections and failed background queries as `error`, which would end the process unheard. */
function openBoss(options: ConstructorOptions, service: "api" | "worker"): PgBoss {
  const boss = new PgBoss(options);
  boss.on("error", connectionLossLogger(service));
  return boss;
}

async function createQueues(boss: PgBoss): Promise<void> {
  for (const name of [COMMAND_QUEUE, REPORT_QUEUE]) await boss.createQueue(name, { policy: "exclusive" });
}

/**
 * Records the application job and sends the queue row in the caller's transaction, so both commit or
 * neither does. Returns false when the operation already succeeded and nothing was sent.
 */
export async function enqueueWithin(boss: PgBoss, client: pg.PoolClient, command: JobCommand, options?: EnqueueOptions): Promise<boolean> {
  const parsed = parseJobCommand(command);
  await client.query(
    `INSERT INTO application_jobs (id, scope_id, kind, subject_ids, idempotency_key, state, coalesce_key)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING', $6)
     ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
    [randomUUID(), parsed.scopeId, parsed.kind, JSON.stringify(subjectIds(parsed)), parsed.operationId, options?.coalesceKey ?? null],
  );
  const stored = await client.query<{ kind: string; subject_ids: Record<string, string | number>; state: string }>(
    "SELECT kind, subject_ids, state FROM application_jobs WHERE scope_id = $1 AND idempotency_key = $2 FOR UPDATE", [parsed.scopeId, parsed.operationId],
  );
  if (stored.rows[0]?.kind !== parsed.kind || !isDeepStrictEqual(stored.rows[0]?.subject_ids, subjectIds(parsed))) throw new ContractError("CONFLICT");
  if (stored.rows[0].state === "SUCCEEDED") return false;
  // The queue row and application acknowledgement share one transaction.
  await boss.send(queueOf(parsed.kind), parsed, {
    db: { executeSql: (sql, values) => client.query(sql, values) },
    singletonKey: `${parsed.scopeId}:${parsed.operationId}`,
    // Bounded exponential backoff with jitter for transient failures; every retry is admitted again.
    retryLimit: options?.retry?.limit ?? RETRY_LIMIT, retryDelay: options?.retry?.delaySeconds ?? 1, retryBackoff: true, retryDelayMax: options?.retry?.maxDelaySeconds ?? 60, expireInSeconds: options?.expireInSeconds ?? 30,
    ...(options?.startAfter ? { startAfter: options.startAfter } : {}),
  });
  return true;
}

export async function enqueueCommand(databaseUrl: string, command: JobCommand, options?: EnqueueOptions): Promise<void> {
  const parsed = parseJobCommand(command);
  const pool = openPool({ connectionString: databaseUrl, max: 2 }, connectionLossLogger("api"));
  const boss = openBoss({ connectionString: databaseUrl, schema: "pgboss" }, "api");
  try {
    await boss.start();
    await createQueues(boss);
    await withTransaction(pool, async (client) => {
      await client.query("SELECT id FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE' FOR SHARE", [parsed.scopeId]).then((result) => {
        if (result.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
      });
      if (parsed.actorUserId) await authorize(client, parsed.actorUserId, parsed.scopeId, actionFor(parsed));
      await enqueueWithin(boss, client, parsed, options);
    });
  } finally {
    await boss.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
    await pool.end();
  }
}

export interface QueueSender {
  readonly boss: PgBoss;
  stop(): Promise<void>;
}

/** A long-lived queue producer for the API and scheduler. */
export async function startQueueSender(databaseUrl: string, service: "api" | "worker" = "api"): Promise<QueueSender> {
  // A producer only: queue maintenance and schedules belong to the worker process.
  const boss = openBoss({ connectionString: databaseUrl, schema: "pgboss", supervise: false, schedule: false }, service);
  await boss.start();
  await createQueues(boss);
  return { boss, stop: () => boss.stop({ graceful: true, timeout: 5000 }) };
}

export async function startCommandWorker(
  databaseUrl: string,
  options?: { beforeApply?: (command: JobCommand) => Promise<void>; allowedHostedDomains?: string[]; handlers?: Partial<Record<JobKind, JobHandler>>; failures?: Partial<Record<JobKind, (command: JobCommand, error: unknown) => Promise<void>>>;
    /** How often expired jobs of dead workers are looked for; pg-boss checks every 60 seconds by default. */
    checkExpiredEverySeconds?: number },
): Promise<QueueRuntime> {
  const pool = openPool({ connectionString: databaseUrl, max: 4 }, connectionLossLogger("worker"));
  const every = options?.checkExpiredEverySeconds;
  const boss = openBoss({ connectionString: databaseUrl, schema: "pgboss", ...(every ? { superviseIntervalSeconds: every, monitorIntervalSeconds: every } : {}) }, "worker");
  await boss.start();
  await createQueues(boss);
  const workOptions = { batchSize: 1, pollingIntervalSeconds: 0.5, perJobResults: true, includeMetadata: true } as const;
  const process = async (jobs: Array<JobWithMetadata<unknown>>) => {
    const results = [];
    for (const job of jobs) {
      let parsedCommand: JobCommand | undefined;
      try {
        const command = parseJobCommand(job.data);
        parsedCommand = command;
        await checkAccess(pool, command, options?.allowedHostedDomains);
        const stored = await pool.query<{ kind: string; subject_ids: Record<string, string | number>; state: string }>(
          "SELECT kind, subject_ids, state FROM application_jobs WHERE scope_id = $1 AND idempotency_key = $2", [command.scopeId, command.operationId],
        );
        if (stored.rows[0] && (stored.rows[0].kind !== command.kind || !isDeepStrictEqual(stored.rows[0].subject_ids, subjectIds(command)))) throw new ContractError("CONFLICT");
        if (stored.rows[0]?.state === "SUCCEEDED") {
          results.push({ id: job.id, status: "completed" as const });
          continue;
        }
        const handler = options?.handlers?.[command.kind];
        if (!handler) throw new ContractError("CAPABILITY_UNAVAILABLE");
        if (options?.beforeApply) {
          await options.beforeApply(command);
          await checkAccess(pool, command, options.allowedHostedDomains);
        }
        await pool.query("UPDATE application_jobs SET state = 'RUNNING', updated_at = clock_timestamp() WHERE scope_id = $1 AND idempotency_key = $2 AND state = 'PENDING'", [command.scopeId, command.operationId]);
        await handler(command, { retryCount: job.retryCount, retryLimit: job.retryLimit, signal: job.signal });
        await withTransaction(pool, async (client) => {
          if (command.actorUserId) {
            await authorize(client, command.actorUserId, command.scopeId, actionFor(command), options?.allowedHostedDomains);
          } else {
            const scope = await client.query("SELECT id FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE' FOR SHARE", [command.scopeId]);
            if (scope.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
          }
          await client.query(
            `INSERT INTO application_jobs (id, scope_id, kind, subject_ids, idempotency_key, state)
             VALUES ($1, $2, $3, $4::jsonb, $5, 'SUCCEEDED')
             ON CONFLICT (scope_id, idempotency_key)
             DO UPDATE SET state = 'SUCCEEDED', updated_at = clock_timestamp()`,
            [randomUUID(), command.scopeId, command.kind, JSON.stringify(subjectIds(command)), command.operationId],
          );
        });
        results.push({ id: job.id, status: "completed" as const });
        writeLog({
          service: "worker",
          operationId: command.operationId,
          scopeId: command.scopeId,
          jobId: job.id,
          outcome: "succeeded",
          message: command.kind,
        });
      } catch (error) {
        const errorClass = classifyOperationalError(error);
        const operationId = parsedCommand?.operationId ?? job.id;
        writeLog({
          service: "worker",
          operationId,
          jobId: job.id,
          outcome: "failed",
          errorClass,
          message: error instanceof Error ? error.name : "Error",
        });
        const permanent = error instanceof SchemaError || error instanceof ContractError || error instanceof PermanentJobError;
        // The last retry is final too: free the in-flight slot so later collection is not wedged.
        // Bookkeeping failures (for example after shutdown) never escape the queue loop; a job left behind is
        // released later by releaseDeadJobs.
        if (parsedCommand && (permanent || job.retryCount >= job.retryLimit)) {
          await pool.query("UPDATE application_jobs SET state = 'FAILED', updated_at = clock_timestamp() WHERE scope_id = $1 AND idempotency_key = $2 AND state <> 'SUCCEEDED'", [parsedCommand.scopeId, operationId]).catch(() => undefined);
          await options?.failures?.[parsedCommand.kind]?.(parsedCommand, error).catch(() => undefined);
        } else if (parsedCommand) {
          await pool.query("UPDATE application_jobs SET state = 'PENDING', updated_at = clock_timestamp() WHERE scope_id = $1 AND idempotency_key = $2 AND state = 'RUNNING'", [parsedCommand.scopeId, operationId]).catch(() => undefined);
        }
        results.push({ id: job.id, status: permanent ? "deadletter" as const : "failed" as const });
      }
    }
    return results;
  };
  for (const name of [COMMAND_QUEUE, REPORT_QUEUE]) await boss.work(name, workOptions, process);
  return {
    async shutdown(stopOptions) {
      await boss.stop({ graceful: stopOptions?.graceful ?? true, timeout: stopOptions?.timeoutMs ?? 2000 });
      await pool.end();
    },
  };
}

function subjectIds(command: JobCommand): Record<string, string | number> {
  return {
    ...(command.actorUserId ? { actorUserId: command.actorUserId } : {}),
    ...(command.accountId ? { accountId: command.accountId } : {}),
    ...(command.runId ? { runId: command.runId } : {}),
    ...(command.generation ? { generation: command.generation } : {}),
  };
}

function actionFor(command: JobCommand) {
  return command.kind === "IMPORT_COMMIT" ? "import_metrics" : command.kind === "GENERATE_ANALYSIS" ? "generate_ai" : command.kind === "REFRESH_CREDENTIAL" || command.kind === "RETENTION_SWEEP" ? "manage_connector" : "refresh";
}

async function checkAccess(pool: pg.Pool, command: JobCommand, allowedHostedDomains?: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    if (command.actorUserId) await authorize(client, command.actorUserId, command.scopeId, actionFor(command), allowedHostedDomains);
    else {
      const result = await client.query("SELECT id FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE'", [command.scopeId]);
      if (result.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
    }
  } finally { client.release(); }
}

/**
 * Marks collection jobs FAILED when their queue job is gone (completed, failed, cancelled or never sent), so a
 * dead job never holds the in-flight slot that new refreshes and schedules coalesce onto.
 */
export async function releaseDeadJobs(client: pg.PoolClient, input: { scopeId?: string; coalesceKey?: string } = {}): Promise<number> {
  const queue = await client.query<{ present: string | null }>("SELECT to_regclass('pgboss.job')::text AS present");
  if (!queue.rows[0]?.present) return 0;
  const released = await client.query(
    `UPDATE application_jobs SET state = 'FAILED', updated_at = clock_timestamp()
     WHERE coalesce_key IS NOT NULL AND state IN ('PENDING', 'RUNNING')
       AND ($1::uuid IS NULL OR scope_id = $1) AND ($2::text IS NULL OR coalesce_key = $2)
       AND NOT EXISTS (
         SELECT 1 FROM pgboss.job
         WHERE job.name = $3 AND job.singleton_key = application_jobs.scope_id::text || ':' || application_jobs.idempotency_key
           AND job.state IN ('created', 'retry', 'active')
       )`,
    [input.scopeId ?? null, input.coalesceKey ?? null, COMMAND_QUEUE],
  );
  return released.rowCount ?? 0;
}
