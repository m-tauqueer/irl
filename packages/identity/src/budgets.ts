import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

const ADMISSION_LOCK = "irl.provider-admission";

export interface Admission {
  reservationId: string;
  coalesced: boolean;
  estimateVersion: number;
  dispatched: false;
}

function cooldownMs(value: string): number {
  const match = /^(\d+) (minutes|hours)$/.exec(value.trim());
  if (!match) throw new ContractError("VALIDATION_ERROR");
  const amount = Number(match[1]);
  return amount * (match[2] === "hours" ? 60 * 60 * 1000 : 60 * 1000);
}

export async function admitCollectionAttempt(
  pool: pg.Pool,
  input: {
    actorUserId: string;
    scopeId: string;
    accountId: string;
    requestIdentity: string;
    estimatedUsage: bigint;
    paid: boolean;
    paidCollectionEnabled: boolean;
    now?: Date;
  },
): Promise<Admission> {
  if (!input.requestIdentity.trim() || input.requestIdentity.length > 128 || input.estimatedUsage < 1n) throw new ContractError("VALIDATION_ERROR");
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [ADMISSION_LOCK]);
    await authorize(client, input.actorUserId, input.scopeId, "refresh");
    const account = await client.query("SELECT 1 FROM scope_accounts WHERE id = $1 AND scope_id = $2", [input.accountId, input.scopeId]);
    if (account.rowCount !== 1) throw new ContractError("NOT_FOUND");
    const existing = await client.query<{ id: string; actor_user_id: string | null; account_id: string; allowance_type: string; reserved_quantity: string; state: string; estimate_version: number }>(
      "SELECT id, actor_user_id, account_id, allowance_type, reserved_quantity::text, state, estimate_version FROM budget_reservations WHERE scope_id = $1 AND request_identity = $2",
      [input.scopeId, input.requestIdentity],
    );
    const prior = existing.rows[0];
    if (prior) {
      if (prior.state === "RELEASED" || prior.actor_user_id !== input.actorUserId || prior.account_id !== input.accountId || prior.allowance_type !== "provider" || BigInt(prior.reserved_quantity) !== input.estimatedUsage) throw new ContractError("CONFLICT");
      return { reservationId: prior.id, coalesced: true, estimateVersion: prior.estimate_version, dispatched: false };
    }
    if (input.paid && !input.paidCollectionEnabled) throw new ContractError("BUDGET_EXHAUSTED");
    const policies = await client.query<{ scope_id: string | null; user_id: string | null; refresh_request_limit: number; manual_cooldown: string; effective_version: number }>(
      `SELECT scope_id, user_id, refresh_request_limit, manual_cooldown, effective_version FROM usage_policies
       WHERE (scope_id IS NULL OR scope_id = $1) AND (user_id IS NULL OR user_id = $2)
       ORDER BY effective_version DESC`,
      [input.scopeId, input.actorUserId],
    );
    const installation = policies.rows.find((row) => row.scope_id === null && row.user_id === null);
    if (!installation) throw new ContractError("BUDGET_EXHAUSTED");
    const applicable = [installation, ...policies.rows.filter((row, index, rows) => (row.scope_id !== null || row.user_id !== null) && rows.findIndex((item) => item.scope_id === row.scope_id && item.user_id === row.user_id) === index)];
    for (const policy of applicable) {
      const used = await client.query<{ used: string }>(
        `SELECT COALESCE(sum(reserved_quantity), 0)::text AS used FROM budget_reservations
         WHERE allowance_type = 'provider' AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')
           AND ($1::uuid IS NULL OR scope_id = $1) AND ($2::uuid IS NULL OR actor_user_id = $2)`,
        [policy.scope_id, policy.user_id],
      );
      if (policy.refresh_request_limit <= 0 || BigInt(used.rows[0]?.used ?? "0") + input.estimatedUsage > BigInt(policy.refresh_request_limit)) {
        throw new ContractError("BUDGET_EXHAUSTED");
      }
    }
    const cooling = await client.query<{ created_at: Date }>(
      `SELECT created_at FROM budget_reservations
       WHERE account_id = $1 AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')
       ORDER BY created_at DESC LIMIT 1`,
      [input.accountId],
    );
    const latest = cooling.rows[0]?.created_at;
    if (latest && now.getTime() - latest.getTime() < Math.max(...applicable.map((policy) => cooldownMs(policy.manual_cooldown)))) throw new ContractError("COOLDOWN_ACTIVE");
    const inFlight = await client.query(
      "SELECT 1 FROM budget_reservations WHERE account_id = $1 AND state IN ('PENDING', 'UNCERTAIN')",
      [input.accountId],
    );
    if ((inFlight.rowCount ?? 0) > 0) throw new ContractError("COOLDOWN_ACTIVE");
    const reservationId = randomUUID();
    await client.query(
      `INSERT INTO budget_reservations (id, request_identity, scope_id, account_id, actor_user_id, allowance_type, reserved_quantity, state, estimate_version)
       VALUES ($1, $2, $3, $4, $5, 'provider', $6, 'PENDING', $7)`,
      [reservationId, input.requestIdentity, input.scopeId, input.accountId, input.actorUserId, input.estimatedUsage.toString(), installation.effective_version],
    );
    return { reservationId, coalesced: false, estimateVersion: installation.effective_version, dispatched: false };
  });
}

export async function reconcileReservation(
  pool: pg.Pool,
  input: { reservationId: string; outcome: "SUCCEEDED" | "FAILED" | "UNCERTAIN"; observedUsage?: bigint | null; evidenceSource: "ESTIMATE" | "PROVIDER" },
): Promise<{ state: "CONFIRMED" | "RELEASED" | "UNCERTAIN" }> {
  if (input.observedUsage != null && input.observedUsage < 0n) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    const reservation = await client.query<{ id: string; scope_id: string; account_id: string; reserved_quantity: string; state: string }>(
      "SELECT id, scope_id, account_id, reserved_quantity::text, state FROM budget_reservations WHERE id = $1 FOR UPDATE",
      [input.reservationId],
    );
    const row = reservation.rows[0];
    if (!row || !row.account_id) throw new ContractError("NOT_FOUND");
    if (row.state === "RELEASED" || row.state === "CONFIRMED") throw new ContractError("CONFLICT");
    if (input.outcome === "UNCERTAIN") {
      await client.query("UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = clock_timestamp() WHERE id = $1", [row.id]);
      return { state: "UNCERTAIN" as const };
    }
    const next = input.outcome === "SUCCEEDED" ? "CONFIRMED" : "RELEASED";
    const updated = await client.query(
      "UPDATE budget_reservations SET state = $2, updated_at = clock_timestamp() WHERE id = $1 AND state IN ('PENDING', 'UNCERTAIN')",
      [row.id, next],
    );
    if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
    await client.query(
      `INSERT INTO usage_ledger_entries (id, reservation_id, scope_id, account_id, estimated_usage, observed_usage, evidence_source, reconciliation)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [randomUUID(), row.id, row.scope_id, row.account_id, row.reserved_quantity, input.outcome === "SUCCEEDED" ? (input.observedUsage ?? null)?.toString() ?? null : null, input.evidenceSource, JSON.stringify({ outcome: input.outcome })],
    );
    return { state: next };
  });
}
