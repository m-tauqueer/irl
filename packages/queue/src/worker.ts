import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { ContractError, SchemaError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { authorize } from "@ca/identity";
import { classifyOperationalError, writeLog } from "@ca/observability";
import { COMMAND_QUEUE, PermanentJobError, parseJobCommand, type JobCommand, type JobKind } from "./command.js";

export interface QueueRuntime {
  shutdown(options?: { graceful?: boolean }): Promise<void>;
}

export async function enqueueCommand(databaseUrl: string, command: JobCommand, options?: { expireInSeconds?: number }): Promise<void> {
  const parsed = parseJobCommand(command);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss" });
  try {
    await boss.start();
    await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
    await withTransaction(pool, async (client) => {
      await client.query("SELECT id FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE' FOR SHARE", [parsed.scopeId]).then((result) => {
        if (result.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
      });
      if (parsed.actorUserId) await authorize(client, parsed.actorUserId, parsed.scopeId, actionFor(parsed));
      await client.query(
        `INSERT INTO application_jobs (id, scope_id, kind, subject_ids, idempotency_key, state)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING')
         ON CONFLICT (scope_id, idempotency_key) DO NOTHING`,
        [randomUUID(), parsed.scopeId, parsed.kind, JSON.stringify(subjectIds(parsed)), parsed.operationId],
      );
      const stored = await client.query<{ kind: string; subject_ids: Record<string, string | number>; state: string }>(
        "SELECT kind, subject_ids, state FROM application_jobs WHERE scope_id = $1 AND idempotency_key = $2 FOR UPDATE", [parsed.scopeId, parsed.operationId],
      );
      if (stored.rows[0]?.kind !== parsed.kind || !isDeepStrictEqual(stored.rows[0]?.subject_ids, subjectIds(parsed))) throw new ContractError("CONFLICT");
      if (stored.rows[0].state === "SUCCEEDED") return;
      // The queue row and application acknowledgement share one transaction.
      await boss.send(COMMAND_QUEUE, parsed, {
        db: { executeSql: (sql, values) => client.query(sql, values) },
        singletonKey: `${parsed.scopeId}:${parsed.operationId}`,
        retryLimit: 3, retryDelay: 1, expireInSeconds: options?.expireInSeconds ?? 30,
      });
    });
  } finally {
    await boss.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
    await pool.end();
  }
}

export async function startCommandWorker(
  databaseUrl: string,
  options?: { beforeApply?: (command: JobCommand) => Promise<void>; allowedHostedDomains?: string[]; handlers?: Partial<Record<JobKind, (command: JobCommand) => Promise<void>>> },
): Promise<QueueRuntime> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss" });
  await boss.start();
  await boss.createQueue(COMMAND_QUEUE, { policy: "exclusive" });
  const workOptions = { batchSize: 1, pollingIntervalSeconds: 0.5, perJobResults: true } as const;
  await boss.work(COMMAND_QUEUE, workOptions, async (jobs) => {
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
        await handler(command);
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
        const operationId = parsedCommand?.operationId ?? job.id;
        writeLog({
          service: "worker",
          operationId,
          jobId: job.id,
          outcome: "failed",
          errorClass,
          message: error instanceof Error ? error.name : "Error",
        });
        if (error instanceof SchemaError || error instanceof ContractError || error instanceof PermanentJobError) {
          if (parsedCommand) {
            await pool.query("UPDATE application_jobs SET state = 'FAILED' WHERE scope_id = $1 AND idempotency_key = $2 AND state <> 'SUCCEEDED'", [parsedCommand.scopeId, operationId]);
          }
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
