import { randomUUID } from "node:crypto";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { classifyOperationalError, writeLog } from "@ca/observability";
import { COMMAND_QUEUE, PermanentJobError, parseJobCommand, type JobCommand } from "./command.js";

export interface QueueRuntime {
  shutdown(options?: { graceful?: boolean }): Promise<void>;
}

export async function enqueueCommand(databaseUrl: string, command: JobCommand, options?: { expireInSeconds?: number }): Promise<void> {
  const parsed = parseJobCommand(command);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss" });
  try {
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO application_jobs (id, scope_id, kind, subject_ids, idempotency_key, state)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING')
         ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
        [randomUUID(), parsed.scopeId, parsed.kind, JSON.stringify(subjectIds(parsed)), parsed.operationId],
      );
    });
    await boss.start();
    await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
    await boss.send(COMMAND_QUEUE, parsed, {
      singletonKey: parsed.operationId,
      retryLimit: 3,
      retryDelay: 1,
      expireInSeconds: options?.expireInSeconds ?? 30,
    });
  } finally {
    await boss.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
    await pool.end();
  }
}

export async function startCommandWorker(
  databaseUrl: string,
  options?: { beforeApply?: (command: JobCommand) => Promise<void> },
): Promise<QueueRuntime> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  const workOptions = { batchSize: 1, pollingIntervalSeconds: 0.5, perJobResults: true } as const;
  await boss.work(COMMAND_QUEUE, workOptions, async (jobs) => {
    const results = [];
    for (const job of jobs) {
      try {
        const command = parseJobCommand(job.data);
        if (options?.beforeApply) {
          await options.beforeApply(command);
        }
        await withTransaction(pool, async (client) => {
          await client.query(
            `INSERT INTO application_jobs (id, scope_id, kind, subject_ids, idempotency_key, state)
             VALUES ($1, $2, $3, $4::jsonb, $5, 'SUCCEEDED')
             ON CONFLICT (scope_id, idempotency_key)
             DO UPDATE SET state = 'SUCCEEDED'`,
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
        const operationId = typeof job.data === "object" && job.data && "operationId" in job.data && typeof job.data.operationId === "string" ? job.data.operationId : job.id;
        writeLog({
          service: "worker",
          operationId,
          jobId: job.id,
          outcome: "failed",
          errorClass,
          message: error instanceof Error ? error.name : "Error",
        });
        if (error instanceof SchemaError || error instanceof ContractError || error instanceof PermanentJobError) {
          results.push({ id: job.id, status: "deadletter" as const });
        } else {
          results.push({ id: job.id, status: "failed" as const });
        }
      }
    }
    return results;
  });
  return {
    async shutdown(stopOptions) {
      await boss.stop({ graceful: stopOptions?.graceful ?? true, timeout: 2000 });
      await pool.end();
    },
  };
}

function subjectIds(command: JobCommand): Record<string, string | number> {
  return {
    ...(command.accountId ? { accountId: command.accountId } : {}),
    ...(command.runId ? { runId: command.runId } : {}),
    ...(command.generation ? { generation: command.generation } : {}),
  };
}
