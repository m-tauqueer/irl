import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { ProviderNotSentError, type EvidenceMetering } from "@ca/domain";
import { authorize } from "./access.js";
import { admitProviderAttempt, markReservationDispatched, noteProviderResponse, reconcileReservation, settleProviderFailure } from "./budgets.js";
import { failCollectionRun } from "./collection.js";

const CALL_TIMEOUT_MS = 15_000;
const LEASE_MS = CALL_TIMEOUT_MS + 60_000;

export interface MeteredTarget { actorUserId: string; scopeId: string; accountId: string; generation: number; provider: string; metering: EvidenceMetering; operationId: string }

/**
 * Makes one identity request through the same steps as every collection call: admission, a run, the mark that it was
 * sent, one call, and one settlement. It is never repeated here. A person asked for it, so the answer is a contract
 * error they can act on.
 */
export async function meteredIdentityCall<T>(pool: pg.Pool, target: MeteredTarget, attempt: number, units: bigint, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { actorUserId, scopeId, accountId, generation, metering, operationId } = target;
  // The page treats paid collection as off here whatever the environment says: only a proven free grant may pay.
  const limits = { paidCollectionEnabled: false, spending: metering.spending, leaseMs: LEASE_MS };
  const admission = await admitProviderAttempt(pool, {
    ...limits, actorUserId, scopeId, accountId, generation, provider: target.provider, purpose: "IDENTITY", operationId, attempt,
    estimate: { units, pricingVersion: metering.pricingVersion, capabilityVersion: metering.pendingCapability },
  });
  const { reservationId } = admission;
  const runId = randomUUID();
  try {
    await withTransaction(pool, async (client) => {
      await authorize(client, actorUserId, scopeId, "manage_connector");
      await client.query(
        `INSERT INTO collection_runs (id, scope_id, account_id, trigger, actor_user_id, idempotency_key, generation, state, started_at, purpose)
         VALUES ($1, $2, $3, 'IDENTITY', $4, $5, $6, 'RUNNING', clock_timestamp(), 'IDENTITY')`,
        [runId, scopeId, accountId, actorUserId, `identity:${operationId}:${attempt}`, generation],
      );
    });
    await markReservationDispatched(pool, { ...limits, reservationId, runId, endpointFamily: "identity", generation, actorUserId });
  } catch (error) {
    await reconcileReservation(pool, { reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", detail: "NOT_DISPATCHED" }).catch(() => undefined);
    throw error;
  }
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let answer: T;
  try {
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("identity call timed out")); }, CALL_TIMEOUT_MS); });
    answer = await Promise.race([call(controller.signal), deadline]);
  } catch (error) {
    const now = new Date();
    const settled = await settleProviderFailure(pool, { reservationId, error, now });
    if (settled.meta) await noteProviderResponse(pool, { reservationId, meta: settled.meta, now }).catch(() => undefined);
    // The account is not active yet, so there is nothing to mark for reconnecting; a pause does apply.
    await failCollectionRun(pool, { scopeId, accountId, runId, reason: settled.reason, now, generation, holdUntil: settled.holdMs > 0 ? new Date(now.getTime() + settled.holdMs) : null });
    if (settled.reason === "THROTTLE") throw new ContractError("PROVIDER_RATE_LIMITED");
    if (settled.reason === "PAYMENT_REQUIRED") throw new ContractError("BUDGET_EXHAUSTED");
    if (settled.reauthorize) throw new ContractError("REAUTH_REQUIRED");
    if (error instanceof ProviderNotSentError || settled.outcome === "UNCERTAIN") throw new ContractError("SERVICE_UNAVAILABLE");
    throw new ContractError("CAPABILITY_UNAVAILABLE");
  } finally { clearTimeout(timer); }
  await reconcileReservation(pool, { reservationId, outcome: "SUCCEEDED", evidenceSource: "ESTIMATE" });
  await pool.query("UPDATE collection_runs SET state = 'SUCCEEDED', finished_at = clock_timestamp() WHERE id = $1 AND scope_id = $2 AND state = 'RUNNING'", [runId, scopeId]);
  return answer;
}
