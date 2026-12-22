import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { ProviderAnswerError, ProviderCallError, ProviderNotSentError, classifyProviderFailure, type CollectionPurpose, type ProviderResponseMeta, type SpendingRule } from "@ca/domain";
import { authorize } from "./access.js";
import { assertOutboundAllowed } from "./outbound.js";

// Every outbound provider attempt, including each retry, passes this one serialized admission.
export const PROVIDER_ADMISSION_LOCK = "irl.provider-admission";
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
/** IDENTITY asks whose login was saved, before the account is active. The others collect from an active account. */
export type ProviderPurpose = CollectionPurpose | "IDENTITY";
const PURPOSES = new Set<ProviderPurpose>(["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS", "IDENTITY"]);
/** Account states in which a saved login waits to be checked. */
const AWAITING_IDENTITY = new Set(["MANUAL_ONLY", "DISCONNECTED", "REAUTH_REQUIRED"]);

/** An earlier call was sent and its answer lost. For a rule with `stopOnUncertain` nothing more is sent until the operator counted it. */
export class UncertainUsageError extends ContractError {
  constructor() {
    super("BUDGET_EXHAUSTED");
    this.name = "UncertainUsageError";
  }
}

/** COOLDOWN_ACTIVE because another attempt for the account is in flight; worth retrying shortly. */
export class AccountBusyError extends ContractError {
  constructor() {
    super("COOLDOWN_ACTIVE");
    this.name = "AccountBusyError";
  }
}

export interface ProviderEstimate {
  units: bigint;
  pricingVersion: string;
  capabilityVersion: string;
}

export interface ProviderAdmissionInput {
  /** The requesting user. Omit for a scheduled job, which runs as the scoped system principal `workerId`. */
  actorUserId?: string;
  workerId?: string;
  scopeId: string;
  accountId: string;
  generation: number;
  provider: string;
  purpose: ProviderPurpose;
  /** Limits in the code that apply on top of the recorded ones. */
  spending?: SpendingRule;
  /** The logical collection operation. Each attempt of it is admitted separately. */
  operationId: string;
  attempt: number;
  estimate: ProviderEstimate;
  paidCollectionEnabled: boolean;
  now?: Date;
  leaseMs?: number;
}

export interface Admission {
  reservationId: string;
  requestIdentity: string;
  /** True when this exact attempt was already admitted and not yet dispatched. */
  coalesced: boolean;
  allowanceId: string;
  estimateVersion: number;
  leaseUntil: Date;
  dispatched: false;
}

interface ReservationRow {
  id: string;
  actor_user_id: string | null;
  account_id: string | null;
  allowance_type: string;
  purpose: string | null;
  reserved_quantity: string;
  state: string;
  estimate_version: number;
  provider_allowance_id: string | null;
  pricing_version: string | null;
  capability_version: string | null;
  dispatched_at: Date | null;
  lease_until: Date | null;
}

function cooldownMs(value: string): number {
  const match = /^(\d+) (minutes|hours)$/.exec(value.trim());
  if (!match) throw new ContractError("VALIDATION_ERROR");
  const amount = Number(match[1]);
  return amount * (match[2] === "hours" ? 60 * 60 * 1000 : 60 * 1000);
}

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export function providerRequestIdentity(operationId: string, attempt: number): string {
  return `${operationId}:${attempt}`;
}

/**
 * Converts this account's expired pending leases. A lease that was never dispatched made no outbound call
 * and is released; one that was dispatched may have been billed and stays reserved as UNCERTAIN.
 * Conditional updates make concurrent recoveries safe: each row changes once.
 */
async function recoverExpiredLeases(client: pg.PoolClient, input: { accountId?: string; now: Date }): Promise<{ released: number; uncertain: number }> {
  const released = await client.query<{ id: string; scope_id: string; account_id: string; reserved_quantity: string }>(
    `UPDATE budget_reservations SET state = 'RELEASED', updated_at = $2
     WHERE allowance_type = 'provider' AND state = 'PENDING' AND dispatched_at IS NULL AND lease_until <= $2
       AND ($1::uuid IS NULL OR account_id = $1)
     RETURNING id, scope_id, account_id, reserved_quantity::text`,
    [input.accountId ?? null, input.now],
  );
  for (const row of released.rows) {
    await client.query(
      `INSERT INTO usage_ledger_entries (id, reservation_id, scope_id, account_id, estimated_usage, observed_usage, evidence_source, reconciliation)
       VALUES ($1, $2, $3, $4, $5, NULL, 'ESTIMATE', '{"outcome":"LEASE_EXPIRED_NOT_DISPATCHED"}'::jsonb)
       ON CONFLICT (reservation_id) DO NOTHING`,
      [randomUUID(), row.id, row.scope_id, row.account_id, row.reserved_quantity],
    );
  }
  const uncertain = await client.query(
    `UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = $2
     WHERE allowance_type = 'provider' AND state = 'PENDING' AND dispatched_at IS NOT NULL AND lease_until <= $2
       AND ($1::uuid IS NULL OR account_id = $1)`,
    [input.accountId ?? null, input.now],
  );
  return { released: released.rowCount ?? 0, uncertain: uncertain.rowCount ?? 0 };
}

export async function admitProviderAttempt(pool: pg.Pool, input: ProviderAdmissionInput): Promise<Admission> {
  if (
    !validText(input.operationId, 96) || !Number.isSafeInteger(input.attempt) || input.attempt < 1 || input.attempt > 1000
    || !validText(input.provider, 32) || !PURPOSES.has(input.purpose) || typeof input.estimate?.units !== "bigint" || input.estimate.units < 1n
    || !validText(input.estimate.pricingVersion, 64) || !validText(input.estimate.capabilityVersion, 64)
    || !Number.isSafeInteger(input.generation) || input.generation < 1
  ) throw new ContractError("VALIDATION_ERROR");
  if (!input.actorUserId && !validText(input.workerId, 128)) throw new ContractError("UNAUTHENTICATED");
  const now = input.now ?? new Date();
  const leaseMs = input.leaseMs ?? DEFAULT_LEASE_MS;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 60 * 60 * 1000) throw new ContractError("VALIDATION_ERROR");
  const requestIdentity = providerRequestIdentity(input.operationId, input.attempt);
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [PROVIDER_ADMISSION_LOCK]);
    await assertOutboundAllowed(client);
    // Role never bypasses metering: members and admins share the same checks below.
    if (input.actorUserId) await authorize(client, input.actorUserId, input.scopeId, input.purpose === "IDENTITY" ? "manage_connector" : "refresh");
    else {
      const scope = await client.query("SELECT 1 FROM scopes WHERE id = $1 AND lifecycle = 'ACTIVE' FOR SHARE", [input.scopeId]);
      if (scope.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
    }
    const account = await client.query<{ generation: number; connection_status: string; collection_not_before: Date | null }>(
      "SELECT generation, connection_status, collection_not_before FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [input.accountId, input.scopeId],
    );
    const accountRow = account.rows[0];
    if (!accountRow) throw new ContractError("NOT_FOUND");
    if (accountRow.generation !== input.generation) throw new ContractError("CONFLICT");
    if (input.purpose === "IDENTITY") {
      if (!AWAITING_IDENTITY.has(accountRow.connection_status)) throw new ContractError("CONFLICT");
    } else {
      if (accountRow.connection_status === "DISCONNECTED" || accountRow.connection_status === "DELETING") throw new ContractError("CONFLICT");
      if (accountRow.connection_status === "REAUTH_REQUIRED") throw new ContractError("REAUTH_REQUIRED");
      if (accountRow.connection_status !== "ACTIVE") throw new ContractError("CAPABILITY_UNAVAILABLE");
    }
    const binding = await client.query<{ capability_version: string }>(
      "SELECT capability_version FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL ORDER BY created_at DESC LIMIT 1",
      [input.accountId, input.scopeId],
    );
    if (!binding.rows[0]) throw new ContractError("CAPABILITY_UNAVAILABLE");
    // A capability change invalidates an estimate made for the earlier capability.
    if (binding.rows[0].capability_version !== input.estimate.capabilityVersion) throw new ContractError("CONFLICT");

    await recoverExpiredLeases(client, { accountId: input.accountId, now });

    const existing = await client.query<ReservationRow>(
      `SELECT id, actor_user_id, account_id, allowance_type, purpose, reserved_quantity::text, state, estimate_version, provider_allowance_id,
              pricing_version, capability_version, dispatched_at, lease_until
       FROM budget_reservations WHERE scope_id = $1 AND request_identity = $2 FOR UPDATE`,
      [input.scopeId, requestIdentity],
    );
    const prior = existing.rows[0];
    if (prior) {
      const same = prior.allowance_type === "provider" && prior.actor_user_id === (input.actorUserId ?? null) && prior.account_id === input.accountId
        && prior.purpose === input.purpose && BigInt(prior.reserved_quantity) === input.estimate.units
        && prior.pricing_version === input.estimate.pricingVersion && prior.capability_version === input.estimate.capabilityVersion;
      // Only an undispatched pending attempt can be resumed. Anything else needs the next attempt number.
      // A replay never extends the lease; dispatch re-checks holds and the allowance before any call.
      if (!same || prior.state !== "PENDING" || prior.dispatched_at !== null || !prior.provider_allowance_id || !prior.lease_until) throw new ContractError("CONFLICT");
      return { reservationId: prior.id, requestIdentity, coalesced: true, allowanceId: prior.provider_allowance_id, estimateVersion: prior.estimate_version, leaseUntil: prior.lease_until, dispatched: false as const };
    }

    if (input.spending?.stopOnUncertain && await lostCalls(client, input.provider, now) > 0) throw new UncertainUsageError();
    // Retry-after from the provider holds every attempt for this account, retries included.
    if (accountRow.collection_not_before && now.getTime() < accountRow.collection_not_before.getTime()) throw new ContractError("PROVIDER_RATE_LIMITED");
    // One in-flight attempt per account: overlapping scans are refused.
    const inFlight = await client.query(
      "SELECT 1 FROM budget_reservations WHERE allowance_type = 'provider' AND account_id = $1 AND state = 'PENDING' AND lease_until > $2 LIMIT 1",
      [input.accountId, now],
    );
    if ((inFlight.rowCount ?? 0) > 0) throw new AccountBusyError();
    // Under such a rule one call at a time leaves the whole installation, so a lost one is noticed before the next.
    if (input.spending?.stopOnUncertain) {
      const elsewhere = await client.query(
        "SELECT 1 FROM budget_reservations JOIN provider_allowances ON provider_allowances.id = provider_allowance_id WHERE provider = $1 AND state = 'PENDING' AND lease_until > $2 LIMIT 1",
        [input.provider, now],
      );
      if (elsewhere.rowCount) throw new AccountBusyError();
    }

    const policies = await client.query<{ scope_id: string | null; user_id: string | null; provider_unit_limit: string; manual_cooldown: string; effective_version: number }>(
      `SELECT scope_id, user_id, provider_unit_limit::text, manual_cooldown, effective_version FROM usage_policies
       WHERE (scope_id IS NULL OR scope_id = $1) AND (user_id IS NULL OR user_id = $2)
       ORDER BY effective_version DESC, id`,
      [input.scopeId, input.actorUserId ?? null],
    );
    const installation = policies.rows.find((row) => row.scope_id === null && row.user_id === null);
    if (!installation) throw new ContractError("BUDGET_EXHAUSTED");
    // The latest policy per dimension applies; local policies only tighten the installation ceiling.
    const applicable = [installation, ...policies.rows.filter((row, index, rows) =>
      (row.scope_id !== null || row.user_id !== null) && rows.findIndex((item) => item.scope_id === row.scope_id && item.user_id === row.user_id) === index,
    )];

    // A user's new operation waits out the manual cooldown for the account and purpose, whoever ran the last
    // one. Scheduled work is paced by its cadence and the one-in-flight rule instead. Retries of the same
    // operation skip the cooldown but still need every allowance below.
    if (input.attempt > 1) {
      // A retry must follow an earlier attempt of the same operation; a new operation cannot start at attempt 2.
      const earlier = await client.query(
        "SELECT 1 FROM budget_reservations WHERE allowance_type = 'provider' AND scope_id = $1 AND account_id = $2 AND purpose = $3 AND operation_id = $4 AND attempt = $5",
        [input.scopeId, input.accountId, input.purpose, input.operationId, input.attempt - 1],
      );
      if (earlier.rowCount !== 1) throw new ContractError("CONFLICT");
    } else if (input.actorUserId) {
      const latest = await client.query<{ created_at: Date }>(
        `SELECT created_at FROM budget_reservations
         WHERE allowance_type = 'provider' AND account_id = $1 AND purpose = $2 AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')
           AND operation_id <> $3
         ORDER BY created_at DESC LIMIT 1`,
        [input.accountId, input.purpose, input.operationId],
      );
      const last = latest.rows[0]?.created_at;
      if (last && now.getTime() - last.getTime() < Math.max(...applicable.map((policy) => cooldownMs(policy.manual_cooldown)))) throw new ContractError("COOLDOWN_ACTIVE");
    }

    for (const policy of applicable) {
      const used = await client.query<{ used: string }>(
        `SELECT COALESCE(sum(reserved_quantity), 0)::text AS used FROM budget_reservations
         WHERE allowance_type = 'provider' AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')
           AND ($1::uuid IS NULL OR scope_id = $1) AND ($2::uuid IS NULL OR actor_user_id = $2)`,
        [policy.scope_id, policy.user_id],
      );
      const recorded = BigInt(policy.provider_unit_limit);
      const limit = input.spending && recorded > input.spending.maxInstallationUnits ? input.spending.maxInstallationUnits : recorded;
      if (limit <= 0n || BigInt(used.rows[0]?.used ?? "0") + input.estimate.units > limit) throw new ContractError("BUDGET_EXHAUSTED");
    }

    // Provider allowance: a free grant first, then a prepaid balance only when the operator enabled paid
    // collection. Expired, disabled, zero and unset allowances admit nothing. Nothing here buys or tops up.
    const allowances = await client.query<{ id: string; funding: string; total_units: string; expires_at: Date | null; recharge_off_checked_at: Date | null; pricing_version: string; used: string }>(
      `SELECT provider_allowances.id, funding, total_units::text, expires_at, recharge_off_checked_at, pricing_version,
              COALESCE((SELECT sum(reserved_quantity) FROM budget_reservations
                        WHERE provider_allowance_id = provider_allowances.id AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')), 0)::text AS used
       FROM provider_allowances
       WHERE provider = $1 AND disabled_at IS NULL
       ORDER BY CASE funding WHEN 'FREE_GRANT' THEN 0 ELSE 1 END, expires_at NULLS LAST, created_at, id`,
      [input.provider],
    );
    const usable = allowances.rows.filter((row) =>
      (!input.spending || provenFree(row, now))
      && (row.expires_at === null || row.expires_at.getTime() > now.getTime())
      && (row.funding === "FREE_GRANT" || input.paidCollectionEnabled)
      && BigInt(row.total_units) > 0n,
    );
    const chosen = usable.find((row) => BigInt(row.total_units) - BigInt(row.used) >= input.estimate.units);
    if (!chosen) throw new ContractError("BUDGET_EXHAUSTED");
    // A price change invalidates the estimate: the caller must estimate again under the current price.
    if (chosen.pricing_version !== input.estimate.pricingVersion) throw new ContractError("CONFLICT");

    const reservationId = randomUUID();
    // A lease never outlives the allowance it was admitted against.
    const leaseUntil = new Date(Math.min(now.getTime() + leaseMs, chosen.expires_at?.getTime() ?? Number.POSITIVE_INFINITY));
    await client.query(
      `INSERT INTO budget_reservations (id, request_identity, scope_id, account_id, actor_user_id, allowance_type, reserved_quantity, state, estimate_version,
                                        provider_allowance_id, purpose, operation_id, attempt, pricing_version, capability_version, lease_until, created_at, updated_at, generation)
       VALUES ($1, $2, $3, $4, $5, 'provider', $6, 'PENDING', $7, $8, $9, $10, $11, $12, $13, $14, $15, $15, $16)`,
      [reservationId, requestIdentity, input.scopeId, input.accountId, input.actorUserId ?? null, input.estimate.units.toString(), installation.effective_version,
        chosen.id, input.purpose, input.operationId, input.attempt, input.estimate.pricingVersion, input.estimate.capabilityVersion, leaseUntil, now, input.generation],
    );
    return { reservationId, requestIdentity, coalesced: false, allowanceId: chosen.id, estimateVersion: installation.effective_version, leaseUntil, dispatched: false as const };
  });
}

interface AllowanceProof { funding: string; expires_at: Date | null; recharge_off_checked_at: Date | null }
/** A free grant with a known expiry, and automatic recharge seen switched off. */
function provenFree(row: AllowanceProof, now: Date): boolean {
  return row.funding === "FREE_GRANT" && row.expires_at !== null && row.recharge_off_checked_at !== null && row.recharge_off_checked_at.getTime() <= now.getTime();
}

/** Calls to this provider whose answer was lost and which nobody has counted yet, in every scope. */
async function lostCalls(client: pg.PoolClient | pg.Pool, provider: string, now: Date): Promise<number> {
  const rows = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM budget_reservations JOIN provider_allowances ON provider_allowances.id = budget_reservations.provider_allowance_id
     WHERE provider_allowances.provider = $1 AND budget_reservations.erased_at IS NULL
       AND (state = 'UNCERTAIN' OR (state = 'PENDING' AND dispatched_at IS NOT NULL AND lease_until <= $2))`,
    [provider, now],
  );
  return rows.rows[0]!.count;
}

/**
 * Persists the RequestAttempt and marks the reservation dispatched, immediately before the outbound call.
 * Everything that can change after admission is checked again here, under the same lock order as admission
 * (account, then reservation): requester permission, generation and connection, binding capability, the
 * retry-after hold, and the allowance's expiry, disabling and price. An expired lease cannot dispatch.
 * The lease is renewed for the call itself, so a live call is never treated as abandoned.
 */
export async function markReservationDispatched(
  pool: pg.Pool,
  input: { reservationId: string; runId: string; endpointFamily: string; generation: number; paidCollectionEnabled: boolean; actorUserId?: string; leaseMs?: number; now?: Date; spending?: SpendingRule },
): Promise<{ attemptId: string; leaseUntil: Date }> {
  const now = input.now ?? new Date();
  const leaseMs = input.leaseMs ?? DEFAULT_LEASE_MS;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 60 * 60 * 1000) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await assertOutboundAllowed(client);
    const lookup = await client.query<{ scope_id: string; account_id: string | null }>("SELECT scope_id, account_id FROM budget_reservations WHERE id = $1", [input.reservationId]);
    const located = lookup.rows[0];
    if (!located?.account_id) throw new ContractError("NOT_FOUND");
    const account = await client.query<{ generation: number; connection_status: string; collection_not_before: Date | null }>(
      "SELECT generation, connection_status, collection_not_before FROM scope_accounts WHERE id = $1 AND scope_id = $2 FOR UPDATE",
      [located.account_id, located.scope_id],
    );
    const reservation = await client.query<{ id: string; request_identity: string; scope_id: string; account_id: string; actor_user_id: string | null; state: string; dispatched_at: Date | null; lease_until: Date | null; reserved_quantity: string; pricing_version: string | null; capability_version: string | null; allowance_type: string; generation: number | null; provider_allowance_id: string | null; purpose: ProviderPurpose }>(
      `SELECT id, request_identity, scope_id, account_id, actor_user_id, state, dispatched_at, lease_until, reserved_quantity::text, pricing_version, capability_version,
              allowance_type, generation, provider_allowance_id, purpose
       FROM budget_reservations WHERE id = $1 FOR UPDATE`,
      [input.reservationId],
    );
    const row = reservation.rows[0];
    if (!row || row.allowance_type !== "provider" || !row.provider_allowance_id) throw new ContractError("NOT_FOUND");
    if (row.state !== "PENDING" || row.dispatched_at || !row.lease_until || row.lease_until.getTime() <= now.getTime()) throw new ContractError("CONFLICT");
    if (row.actor_user_id) {
      if (input.actorUserId !== row.actor_user_id) throw new ContractError("CONFLICT");
      await authorize(client, row.actor_user_id, row.scope_id, row.purpose === "IDENTITY" ? "manage_connector" : "refresh");
    }
    // A disconnect or reconnect after admission fences the dispatch; the generation is the one admitted.
    const accountRow = account.rows[0];
    if (!accountRow || accountRow.generation !== row.generation || accountRow.generation !== input.generation
      || (row.purpose === "IDENTITY" ? !AWAITING_IDENTITY.has(accountRow.connection_status) : accountRow.connection_status !== "ACTIVE")) throw new ContractError("CONFLICT");
    if (accountRow.collection_not_before && now.getTime() < accountRow.collection_not_before.getTime()) throw new ContractError("PROVIDER_RATE_LIMITED");
    const binding = await client.query<{ capability_version: string }>(
      "SELECT capability_version FROM collector_bindings WHERE account_id = $1 AND scope_id = $2 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL ORDER BY created_at DESC LIMIT 1",
      [row.account_id, row.scope_id],
    );
    if (binding.rows[0]?.capability_version !== row.capability_version) throw new ContractError("CONFLICT");
    const allowance = await client.query<AllowanceProof & { pricing_version: string; disabled_at: Date | null }>(
      "SELECT funding, expires_at, recharge_off_checked_at, pricing_version, disabled_at FROM provider_allowances WHERE id = $1 FOR SHARE",
      [row.provider_allowance_id],
    );
    const funding = allowance.rows[0];
    if (!funding || funding.disabled_at || (funding.expires_at && funding.expires_at.getTime() <= now.getTime()) || (funding.funding !== "FREE_GRANT" && !input.paidCollectionEnabled)) throw new ContractError("BUDGET_EXHAUSTED");
    if (input.spending && !provenFree(funding, now)) throw new ContractError("BUDGET_EXHAUSTED");
    if (funding.pricing_version !== row.pricing_version) throw new ContractError("CONFLICT");
    const leaseUntil = new Date(Math.min(now.getTime() + leaseMs, funding.expires_at?.getTime() ?? Number.POSITIVE_INFINITY));
    const attemptId = randomUUID();
    await client.query(
      `INSERT INTO request_attempts (id, run_id, scope_id, account_id, endpoint_family, attempt_identity, dispatched_at, outcome, resource_estimate, reconciliation_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'DISPATCHED', $8::jsonb, 'PENDING')`,
      [attemptId, input.runId, row.scope_id, row.account_id, input.endpointFamily, row.request_identity, now, JSON.stringify({ units: row.reserved_quantity, pricingVersion: row.pricing_version })],
    );
    await client.query("UPDATE budget_reservations SET dispatched_at = $2, request_attempt_id = $3, lease_until = $4, updated_at = $2 WHERE id = $1", [row.id, now, attemptId, leaseUntil]);
    return { attemptId, leaseUntil };
  });
}

export type ReconcileOutcome = "SUCCEEDED" | "FAILED" | "UNCERTAIN";

/**
 * Settles a provider reservation once.
 * - SUCCEEDED confirms it. Provider-reported usage is stored apart from the estimate.
 * - FAILED releases it only when nothing was dispatched, or the provider itself answered with a failure.
 *   With `notSent` this machine knows no connection was made. Any other failure known only locally after dispatch (timeout, crash) stays UNCERTAIN.
 * - UNCERTAIN keeps a dispatched reservation counted until provider evidence settles it.
 * A confirmed or released reservation cannot be settled again.
 */
export async function reconcileReservation(
  pool: pg.Pool,
  input: { reservationId: string; outcome: ReconcileOutcome; observedUsage?: bigint | null; evidenceSource: "ESTIMATE" | "PROVIDER"; detail?: string; now?: Date; /** No connection was made, although the attempt was already marked as sent. */ notSent?: boolean },
): Promise<{ state: "CONFIRMED" | "RELEASED" | "UNCERTAIN" }> {
  if (input.observedUsage != null && input.observedUsage < 0n) throw new ContractError("VALIDATION_ERROR");
  if (input.evidenceSource !== "ESTIMATE" && input.evidenceSource !== "PROVIDER") throw new ContractError("VALIDATION_ERROR");
  if (input.observedUsage != null && input.evidenceSource !== "PROVIDER") throw new ContractError("VALIDATION_ERROR");
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    const reservation = await client.query<{ id: string; scope_id: string; account_id: string | null; reserved_quantity: string; state: string; dispatched_at: Date | null; request_attempt_id: string | null; allowance_type: string }>(
      "SELECT id, scope_id, account_id, reserved_quantity::text, state, dispatched_at, request_attempt_id, allowance_type FROM budget_reservations WHERE id = $1 FOR UPDATE",
      [input.reservationId],
    );
    const row = reservation.rows[0];
    if (!row || !row.account_id || row.allowance_type !== "provider") throw new ContractError("NOT_FOUND");
    if (row.state === "RELEASED" || row.state === "CONFIRMED") throw new ContractError("CONFLICT");
    const dispatched = row.dispatched_at !== null;
    let next: "CONFIRMED" | "RELEASED" | "UNCERTAIN";
    if (input.outcome === "SUCCEEDED") {
      if (!dispatched) throw new ContractError("CONFLICT");
      next = "CONFIRMED";
    } else if (input.outcome === "FAILED") {
      next = !dispatched || input.notSent || input.evidenceSource === "PROVIDER" ? "RELEASED" : "UNCERTAIN";
    } else {
      // An attempt that never left cannot be uncertain; it is simply released.
      next = dispatched ? "UNCERTAIN" : "RELEASED";
    }
    if (next === "UNCERTAIN") {
      await client.query("UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = $2 WHERE id = $1 AND state IN ('PENDING', 'UNCERTAIN')", [row.id, now]);
      if (row.request_attempt_id) await client.query("UPDATE request_attempts SET reconciliation_state = 'UNCERTAIN', outcome = $2 WHERE id = $1", [row.request_attempt_id, input.detail ?? input.outcome]);
      return { state: "UNCERTAIN" as const };
    }
    // Provider-reported usage above the estimate counts against every cap from now on; the ledger keeps the estimate.
    const counted = next === "CONFIRMED" && input.evidenceSource === "PROVIDER" && input.observedUsage != null && input.observedUsage > BigInt(row.reserved_quantity)
      ? input.observedUsage.toString() : row.reserved_quantity;
    const updated = await client.query("UPDATE budget_reservations SET state = $2, updated_at = $3, reserved_quantity = $4 WHERE id = $1 AND state IN ('PENDING', 'UNCERTAIN')", [row.id, next, now, counted]);
    if (updated.rowCount !== 1) throw new ContractError("CONFLICT");
    const observed = next === "CONFIRMED" && input.evidenceSource === "PROVIDER" ? (input.observedUsage ?? null) : next === "RELEASED" && input.evidenceSource === "PROVIDER" && dispatched ? 0n : null;
    await client.query(
      `INSERT INTO usage_ledger_entries (id, attempt_id, reservation_id, scope_id, account_id, estimated_usage, observed_usage, evidence_source, reconciliation)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [randomUUID(), row.request_attempt_id, row.id, row.scope_id, row.account_id, row.reserved_quantity, observed?.toString() ?? null, input.evidenceSource,
        JSON.stringify({ outcome: input.outcome, ...(input.detail ? { detail: input.detail } : {}) })],
    );
    if (row.request_attempt_id) await client.query("UPDATE request_attempts SET reconciliation_state = $2, outcome = $3 WHERE id = $1", [row.request_attempt_id, next, input.detail ?? input.outcome]);
    return { state: next };
  });
}

const ignoreSettled = (error: unknown): void => { if (!(error instanceof ContractError && error.code === "CONFLICT")) throw error; };

export interface SettledFailure {
  /** A short code for the run: never provider text. */
  reason: string;
  outcome: "RELEASED" | "UNCERTAIN" | "COUNTED";
  holdMs: number;
  reauthorize: boolean;
  /** The same request may be tried again soon. */
  transient: boolean;
  meta: ProviderResponseMeta | null;
}

/**
 * Settles a call that brought no usable answer, by what is known about it: never connected (released), refused by the
 * provider (released), answered but unusable (counted in full), or lost (stays reserved). When the provider asks for
 * payment, every allowance for it is stopped first, so nothing in the installation calls it again. Safe to repeat.
 */
export async function settleProviderFailure(pool: pg.Pool, input: { reservationId: string; error: unknown; now: Date }): Promise<SettledFailure> {
  const { error, reservationId, now } = input;
  const settle = (outcome: ReconcileOutcome, evidenceSource: "ESTIMATE" | "PROVIDER", detail: string, notSent = false) =>
    reconcileReservation(pool, { reservationId, outcome, evidenceSource, detail, now, notSent }).then(() => undefined, ignoreSettled);
  const base = { holdMs: 0, reauthorize: false, transient: false, meta: null };
  if (error instanceof ProviderNotSentError) {
    await settle("FAILED", "ESTIMATE", "NOT_SENT", true);
    return { ...base, reason: "NOT_SENT", outcome: "RELEASED", transient: true };
  }
  if (error instanceof ProviderAnswerError) {
    await settle("SUCCEEDED", "ESTIMATE", error.reason);
    return { ...base, reason: error.reason, outcome: "COUNTED", reauthorize: error.reason === "WRONG_ACCOUNT" || error.reason === "PERMISSION", meta: error.meta };
  }
  if (error instanceof ProviderCallError) {
    const failure = classifyProviderFailure({ status: error.status, retryAfterSeconds: error.retryAfterSeconds });
    if (failure.kind === "PAYMENT_REQUIRED") {
      await pool.query(
        `UPDATE provider_allowances SET disabled_at = $2, stopped_reason = 'PAYMENT_REQUIRED'
         WHERE disabled_at IS NULL AND provider = (SELECT provider FROM provider_allowances JOIN budget_reservations ON provider_allowance_id = provider_allowances.id WHERE budget_reservations.id = $1)`,
        [reservationId, now],
      );
    }
    // A provider error answer is a known outcome; a 5xx may have been processed, so it stays reserved.
    const lost = failure.kind === "TRANSIENT";
    await settle(lost ? "UNCERTAIN" : "FAILED", lost ? "ESTIMATE" : "PROVIDER", failure.kind);
    return {
      reason: failure.kind, outcome: lost ? "UNCERTAIN" : "RELEASED", transient: lost, meta: error.meta,
      holdMs: failure.kind === "THROTTLE" ? (failure.retryAfterMs ?? 15 * 60 * 1000) : 0, reauthorize: failure.connectionStatus === "REAUTH_REQUIRED",
    };
  }
  // Timeout, abort or a broken connection after sending: the outcome is unknown and stays reserved.
  await settle("FAILED", "ESTIMATE", "TIMEOUT");
  return { ...base, reason: "TIMEOUT", outcome: "UNCERTAIN", transient: true };
}

/** Keeps what the response said about its rate limit and its id, and waits when no request is left in the window. */
export async function noteProviderResponse(pool: pg.Pool, input: { reservationId: string; meta: ProviderResponseMeta; now: Date }): Promise<void> {
  await withTransaction(pool, async (client) => {
    const held = input.meta.remaining === 0 && input.meta.resetAt && Date.parse(input.meta.resetAt) > input.now.getTime() ? new Date(Math.min(Date.parse(input.meta.resetAt), input.now.getTime() + 86_400_000)) : null;
    const row = (await client.query<{ scope_id: string; account_id: string | null; request_attempt_id: string | null }>("SELECT scope_id, account_id, request_attempt_id FROM budget_reservations WHERE id = $1", [input.reservationId])).rows[0];
    if (!row?.account_id || !row.request_attempt_id) return;
    if (held) await holdAccountCollection(client, { scopeId: row.scope_id, accountId: row.account_id, until: held });
    await client.query("UPDATE request_attempts SET rate_limit_metadata = $2::jsonb WHERE id = $1", [row.request_attempt_id, JSON.stringify(input.meta)]);
  });
}

/** Lost calls to one provider that wait for the operator. */
export async function lostProviderCalls(pool: pg.Pool, input: { provider: string; now?: Date }): Promise<number> {
  return lostCalls(pool, input.provider, input.now ?? new Date());
}

/**
 * The operator has looked at the provider's own usage page. Every lost call is counted as charged in full, which is the
 * only answer irl can defend, and calls may go on. Nothing is refunded.
 */
export async function countLostCalls(pool: pg.Pool, input: { provider: string; now?: Date }): Promise<{ counted: number }> {
  const now = input.now ?? new Date();
  await recoverStaleReservations(pool, { now });
  const rows = await pool.query<{ id: string }>(
    `SELECT budget_reservations.id FROM budget_reservations JOIN provider_allowances ON provider_allowances.id = budget_reservations.provider_allowance_id
     WHERE provider_allowances.provider = $1 AND budget_reservations.erased_at IS NULL AND state = 'UNCERTAIN' ORDER BY budget_reservations.created_at`,
    [input.provider],
  );
  let counted = 0;
  for (const row of rows.rows) {
    await reconcileReservation(pool, { reservationId: row.id, outcome: "SUCCEEDED", evidenceSource: "ESTIMATE", detail: "OPERATOR_COUNTED", now }).then(() => { counted += 1; }, ignoreSettled);
  }
  return { counted };
}

/** Recovery sweep for every account: safe to run from several workers at once. */
export async function recoverStaleReservations(pool: pg.Pool, input: { now?: Date } = {}): Promise<{ released: number; uncertain: number }> {
  return withTransaction(pool, (client) => recoverExpiredLeases(client, { now: input.now ?? new Date() }));
}

/** Records a provider retry-after hold for the account. Later holds never shorten an existing one. */
export async function holdAccountCollection(client: pg.PoolClient, input: { scopeId: string; accountId: string; until: Date }): Promise<void> {
  await client.query(
    "UPDATE scope_accounts SET collection_not_before = GREATEST(COALESCE(collection_not_before, $3), $3) WHERE id = $1 AND scope_id = $2",
    [input.accountId, input.scopeId, input.until],
  );
}

export type AllowanceState = "AVAILABLE" | "EXHAUSTED" | "EXPIRED" | "PAID_DISABLED" | "STOPPED" | "UNSET";

/** Installation-wide provider allowance state; it carries no scope's data. */
export async function providerAllowanceState(
  client: pg.PoolClient | pg.Pool,
  input: { provider: string; paidCollectionEnabled: boolean; now?: Date; spending?: SpendingRule },
): Promise<AllowanceState> {
  const now = input.now ?? new Date();
  const rows = await client.query<AllowanceProof & { total_units: string; used: string }>(
    `SELECT funding, total_units::text, expires_at, recharge_off_checked_at,
            COALESCE((SELECT sum(reserved_quantity) FROM budget_reservations
                      WHERE provider_allowance_id = provider_allowances.id AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')), 0)::text AS used
     FROM provider_allowances WHERE provider = $1 AND disabled_at IS NULL`,
    [input.provider],
  );
  if (rows.rows.length === 0) {
    const stopped = await client.query("SELECT 1 FROM provider_allowances WHERE provider = $1 AND stopped_reason IS NOT NULL LIMIT 1", [input.provider]);
    return stopped.rowCount ? "STOPPED" : "UNSET";
  }
  const recorded = input.spending ? rows.rows.filter((row) => provenFree(row, now)) : rows.rows;
  if (recorded.length === 0) return "UNSET";
  const live = recorded.filter((row) => row.expires_at === null || row.expires_at.getTime() > now.getTime());
  if (live.length === 0) return "EXPIRED";
  const fundable = live.filter((row) => row.funding === "FREE_GRANT" || input.paidCollectionEnabled);
  if (fundable.length === 0) return "PAID_DISABLED";
  return fundable.some((row) => BigInt(row.total_units) - BigInt(row.used) > 0n) ? "AVAILABLE" : "EXHAUSTED";
}

/** Scope usage with local estimates and provider-reported usage kept apart. */
export async function providerUsageSummary(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string },
): Promise<{ pendingUnits: string; uncertainUnits: string; confirmedEstimatedUnits: string; providerReportedUnits: string; confirmedWithoutProviderReport: number; released: number }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const states = await client.query<{ pending: string; uncertain: string; released: number }>(
      `SELECT COALESCE(sum(reserved_quantity) FILTER (WHERE state = 'PENDING'), 0)::text AS pending,
              COALESCE(sum(reserved_quantity) FILTER (WHERE state = 'UNCERTAIN'), 0)::text AS uncertain,
              count(*) FILTER (WHERE state = 'RELEASED')::int AS released
       FROM budget_reservations WHERE scope_id = $1 AND allowance_type = 'provider'`,
      [input.scopeId],
    );
    const ledger = await client.query<{ estimated: string; reported: string; unreported: number }>(
      `SELECT COALESCE(sum(ledger.estimated_usage), 0)::text AS estimated,
              COALESCE(sum(ledger.observed_usage) FILTER (WHERE ledger.evidence_source = 'PROVIDER'), 0)::text AS reported,
              count(*) FILTER (WHERE ledger.observed_usage IS NULL)::int AS unreported
       FROM usage_ledger_entries ledger JOIN budget_reservations reservation ON reservation.id = ledger.reservation_id
       WHERE ledger.scope_id = $1 AND reservation.allowance_type = 'provider' AND reservation.state = 'CONFIRMED'`,
      [input.scopeId],
    );
    return {
      pendingUnits: states.rows[0]?.pending ?? "0",
      uncertainUnits: states.rows[0]?.uncertain ?? "0",
      confirmedEstimatedUnits: ledger.rows[0]?.estimated ?? "0",
      providerReportedUnits: ledger.rows[0]?.reported ?? "0",
      confirmedWithoutProviderReport: ledger.rows[0]?.unreported ?? 0,
      released: states.rows[0]?.released ?? 0,
    };
  });
}

/**
 * True when every applicable provider-unit policy (installation, scope, requester) has a positive limit.
 * Used to refuse a request before it is counted or queued; admission still makes the full check per attempt.
 */
export async function providerLimitsOpen(client: pg.PoolClient, input: { scopeId: string; userId?: string }): Promise<boolean> {
  const policies = await client.query<{ scope_id: string | null; user_id: string | null; provider_unit_limit: string }>(
    `SELECT scope_id, user_id, provider_unit_limit::text FROM usage_policies
     WHERE (scope_id IS NULL OR scope_id = $1) AND (user_id IS NULL OR user_id = $2)
     ORDER BY effective_version DESC, id`,
    [input.scopeId, input.userId ?? null],
  );
  const latest = policies.rows.filter((row, index, rows) => rows.findIndex((item) => item.scope_id === row.scope_id && item.user_id === row.user_id) === index);
  return latest.some((row) => row.scope_id === null && row.user_id === null) && latest.every((row) => BigInt(row.provider_unit_limit) > 0n);
}
