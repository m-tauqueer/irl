import { createHash } from "node:crypto";
import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { postCountsPurpose, runtimeFor, type CollectionPurpose, type CollectorRegistry } from "@ca/domain";
import { assertOutboundAllowed, authorize, COMMAND_ADMISSION_LOCK, providerAllowanceState, providerLimitsOpen, reserveCommandWith } from "@ca/identity";
import type { JobKind } from "./command.js";
import { enqueueWithin, releaseDeadJobs } from "./worker.js";

export const PURPOSE_JOB: Record<CollectionPurpose, JobKind> = {
  DISCOVERY: "DISCOVER_POSTS",
  POST_METRICS: "COLLECT_POST_METRICS",
  ACCOUNT_METRICS: "COLLECT_ACCOUNT_METRICS",
};

export function collectionCoalesceKey(accountId: string, purpose: CollectionPurpose): string {
  return `collect:${accountId}:${purpose}`;
}

/** A stable UUID for a name, so a replayed request maps to the same operation. */
export function deterministicOperationId(name: string): string {
  const hex = createHash("sha256").update(name).digest("hex");
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface RefreshAcknowledgement {
  operationId: string;
  /** QUEUED: a new job. COALESCED: joined identical in-flight work. REPLAYED: this request was already accepted. */
  status: "QUEUED" | "COALESCED" | "REPLAYED";
  /** A refresh acknowledgement never claims a provider call happened. */
  dispatched: false;
}

interface RefreshInput {
  actorUserId: string;
  scopeId: string;
  accountId: string;
  requestIdentity: string;
  registry: CollectorRegistry;
  paidCollectionEnabled: boolean;
  purpose?: CollectionPurpose;
  now?: Date;
}

/** Every refusal a refresh can meet before it is counted or queued. Returns the account generation and what to run. */
async function checkRefreshable(client: pg.PoolClient, input: RefreshInput): Promise<{ generation: number; purpose: CollectionPurpose }> {
  await authorize(client, input.actorUserId, input.scopeId, "refresh");
  const account = await client.query<{ generation: number; connection_status: string; collection_not_before: Date | null; adapter_version: string | null }>(
    `SELECT scope_accounts.generation, scope_accounts.connection_status, scope_accounts.collection_not_before,
            (SELECT adapter_version FROM collector_bindings
             WHERE account_id = scope_accounts.id AND scope_id = scope_accounts.scope_id AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL
             ORDER BY created_at DESC LIMIT 1) AS adapter_version
     FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR SHARE`,
    [input.accountId, input.scopeId],
  );
  const row = account.rows[0];
  if (!row) throw new ContractError("NOT_FOUND");
  if (row.connection_status === "REAUTH_REQUIRED") throw new ContractError("REAUTH_REQUIRED");
  if (row.connection_status !== "ACTIVE" || !row.adapter_version) throw new ContractError("CAPABILITY_UNAVAILABLE");
  await assertOutboundAllowed(client);
  // Unless the caller says otherwise, a refresh brings post counts, by whichever job this source delivers them with.
  const known = input.registry.resolve(row.adapter_version);
  const purpose = input.purpose ?? (known ? postCountsPurpose(known.definition) : "POST_METRICS");
  const runtime = runtimeFor(input.registry, row.adapter_version, purpose);
  const now = input.now ?? new Date();
  if (row.collection_not_before && now.getTime() < row.collection_not_before.getTime()) throw new ContractError("PROVIDER_RATE_LIMITED");
  // Zero provider limits, or an exhausted, expired or unset allowance, stop before anything is counted or queued.
  if (!(await providerLimitsOpen(client, { scopeId: input.scopeId, userId: input.actorUserId }))) throw new ContractError("BUDGET_EXHAUSTED");
  const allowance = await providerAllowanceState(client, { provider: runtime.definition.platform, paidCollectionEnabled: input.paidCollectionEnabled, now, ...(runtime.spending ? { spending: runtime.spending } : {}) });
  if (allowance !== "AVAILABLE") throw new ContractError("BUDGET_EXHAUSTED");
  return { generation: row.generation, purpose };
}

/**
 * Admits a user's refresh request for one account and queues one collection job, or joins identical
 * in-flight work. Personal owners and workspace members may refresh within shared limits; role never
 * changes the limits, and a refresh cannot change sources, credentials or polling. Unavailable collectors
 * fail before any reservation, job or queue connection. Each provider attempt is admitted again by the worker.
 */
export async function requestAccountRefresh(
  pool: pg.Pool,
  queue: PgBoss | (() => Promise<PgBoss>),
  input: RefreshInput,
): Promise<RefreshAcknowledgement> {
  if (typeof input.requestIdentity !== "string" || !/^[A-Za-z0-9._:-]{1,96}$/.test(input.requestIdentity)) throw new ContractError("VALIDATION_ERROR");
  const operationId = deterministicOperationId(JSON.stringify(["refresh", input.scopeId, input.actorUserId, input.requestIdentity]));
  // Preflight without the global lock, so an unavailable refresh never opens the queue and the queue never
  // starts while the lock is held. The locked transaction below repeats every check.
  const replayed = await withTransaction(pool, async (client) => {
    const replay = await client.query("SELECT 1 FROM application_jobs WHERE scope_id = $1 AND idempotency_key = $2", [input.scopeId, operationId]);
    if (replay.rowCount === 1) return true;
    await checkRefreshable(client, input);
    return false;
  });
  const boss = replayed ? null : typeof queue === "function" ? await queue() : queue;
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [COMMAND_ADMISSION_LOCK]);
    await authorize(client, input.actorUserId, input.scopeId, "refresh");
    const replay = await client.query<{ subject_ids: { accountId?: string } }>(
      "SELECT subject_ids FROM application_jobs WHERE scope_id = $1 AND idempotency_key = $2",
      [input.scopeId, operationId],
    );
    if (replay.rows[0]) {
      if (replay.rows[0].subject_ids.accountId !== input.accountId) throw new ContractError("CONFLICT");
      return { operationId, status: "REPLAYED" as const, dispatched: false as const };
    }
    const { generation, purpose } = await checkRefreshable(client, input);
    const coalesceKey = collectionCoalesceKey(input.accountId, purpose);
    // A job whose queue row is gone (crashed worker, exhausted retries) no longer counts as in flight.
    await releaseDeadJobs(client, { scopeId: input.scopeId, coalesceKey });
    const inFlight = await client.query<{ idempotency_key: string }>(
      "SELECT idempotency_key FROM application_jobs WHERE scope_id = $1 AND coalesce_key = $2 AND state IN ('PENDING', 'RUNNING')",
      [input.scopeId, coalesceKey],
    );
    if (inFlight.rows[0]) return { operationId: inFlight.rows[0].idempotency_key, status: "COALESCED" as const, dispatched: false as const };
    if (!boss) throw new ContractError("CONFLICT");
    // The request is counted under the operation identity, which already includes the requester.
    const reserved = await reserveCommandWith(client, { userId: input.actorUserId, scopeId: input.scopeId, action: "refresh", requestIdentity: `refresh:${operationId}` });
    if (!reserved) throw new ContractError("CONFLICT");
    await enqueueWithin(boss, client, {
      operationId,
      scopeId: input.scopeId,
      kind: PURPOSE_JOB[purpose],
      accountId: input.accountId,
      generation,
      actorUserId: input.actorUserId,
    }, { coalesceKey, expireInSeconds: 300 });
    return { operationId, status: "QUEUED" as const, dispatched: false as const };
  });
}
