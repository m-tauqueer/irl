import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { maximumUsage, usageCostMicros, type ActiveReportRuntime, type AttemptEstimate, type DecodedResult, type PreparedReportRequest, type RateCard } from "@ca/domain";
import { COMMAND_ADMISSION_LOCK, reserveCommandWith } from "./access.js";

/** Provider calls one report may make in total. Only an attempt that was certainly not charged is followed by another. */
export const MAX_REPORT_ATTEMPTS = 3;
/** How long an admitted attempt may wait for a worker before its reservation is released. */
const QUEUE_LEASE_MS = 15 * 60 * 1000;
/** Time beyond the call deadline in which the answer must be recorded; after it the attempt counts as uncertain. */
const RECORD_MS = 60 * 1000;

/** Every change of report money or state takes this lock first, so one transaction at a time reads and writes the ceilings. */
export async function lockReports(client: pg.PoolClient): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [COMMAND_ADMISSION_LOCK]);
}

export type CeilingState = "OPEN" | "RATE_CARD_MISSING" | "LIMITS_UNSET" | "LIMIT_REACHED" | "BUSY";
interface Policy { scope_id: string | null; user_id: string | null; ai_request_limit: number; ai_token_limit: number; ai_concurrency_limit: number; ai_cost_limit_micros: string; ai_rate_card_version: string | null; effective_version: number }

/** With `at`, only a price list that is current then. Without it, the list an earlier attempt was priced with. */
async function rateCard(client: pg.PoolClient, model: { provider: string; model: string }, version: string | null, at: Date | null): Promise<RateCard | null> {
  if (!version) return null;
  const found = await client.query<{ version: string; input: string; output: string }>(
    `SELECT version, input_micros_per_million_tokens::text AS input, output_micros_per_million_tokens::text AS output FROM ai_rate_cards
     WHERE provider = $1 AND model = $2 AND version = $3 AND ($4::timestamptz IS NULL OR (disabled_at IS NULL AND valid_until > $4))`,
    [model.provider, model.model, version, at],
  );
  const row = found.rows[0];
  return row ? { version: row.version, inputMicrosPerMillionTokens: BigInt(row.input), outputMicrosPerMillionTokens: BigInt(row.output) } : null;
}

/**
 * The one ceiling check: installation, scope and requester, each for requests, tokens, money and calls in flight.
 * The latest policy per dimension applies, and local policies only tighten. Zero, unset, a missing or expired price
 * list, or a ceiling set for another price list all deny. Pending, confirmed and uncertain attempts all count.
 */
export async function reportCeilings(
  client: pg.PoolClient,
  input: { scopeId: string; userId: string; runtime: ActiveReportRuntime; now: Date; prepared?: PreparedReportRequest; newRequest: boolean; exceptReservationId?: string },
): Promise<{ state: CeilingState; card: RateCard | null; estimate: AttemptEstimate; policyVersion: number }> {
  const rows = await client.query<Policy>(
    `SELECT scope_id, user_id, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros::text, ai_rate_card_version, effective_version FROM usage_policies
     WHERE (scope_id IS NULL OR scope_id = $1) AND (user_id IS NULL OR user_id = $2) ORDER BY effective_version DESC, id`,
    [input.scopeId, input.userId],
  );
  const latest = rows.rows.filter((row, index, all) => all.findIndex((item) => item.scope_id === row.scope_id && item.user_id === row.user_id) === index);
  const installation = latest.find((row) => row.scope_id === null && row.user_id === null);
  const denied = { card: null, estimate: { tokens: 0n, costMicros: 0n }, policyVersion: installation?.effective_version ?? 0 };
  if (!installation || latest.some((row) => row.ai_request_limit <= 0 || row.ai_token_limit <= 0 || row.ai_concurrency_limit <= 0 || BigInt(row.ai_cost_limit_micros) <= 0n)) return { state: "LIMITS_UNSET", ...denied };
  const card = await rateCard(client, input.runtime, installation.ai_rate_card_version, input.now);
  if (!card) return { state: "RATE_CARD_MISSING", ...denied };
  // Without a prepared request this only says whether anything is left at all.
  const estimate = input.prepared ? maximumUsage(input.prepared, card) : { tokens: 1n, costMicros: 1n };
  let state: CeilingState = "OPEN";
  for (const policy of latest) {
    const used = await client.query<{ requests: string; tokens: string; cost: string; active: string }>(
      `SELECT COALESCE(sum(reserved_quantity) FILTER (WHERE allowance_type = 'generate_ai'), 0)::text AS requests,
              COALESCE(sum(reserved_tokens) FILTER (WHERE allowance_type = 'ai_attempt'), 0)::text AS tokens,
              COALESCE(sum(reserved_cost_micros) FILTER (WHERE allowance_type = 'ai_attempt'), 0)::text AS cost,
              count(*) FILTER (WHERE allowance_type = 'ai_attempt' AND state = 'PENDING')::text AS active
       FROM budget_reservations
       WHERE allowance_type IN ('generate_ai', 'ai_attempt') AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN') AND id IS DISTINCT FROM $3
         AND ($1::uuid IS NULL OR scope_id = $1) AND ($2::uuid IS NULL OR actor_user_id = $2)`,
      [policy.scope_id, policy.user_id, input.exceptReservationId ?? null],
    );
    const sum = used.rows[0]!;
    if (BigInt(sum.requests) + (input.newRequest ? 1n : 0n) > BigInt(policy.ai_request_limit)
      || BigInt(sum.tokens) + estimate.tokens > BigInt(policy.ai_token_limit)
      || BigInt(sum.cost) + estimate.costMicros > BigInt(policy.ai_cost_limit_micros)) return { state: "LIMIT_REACHED", card, estimate, policyVersion: installation.effective_version };
    if (BigInt(sum.active) + 1n > BigInt(policy.ai_concurrency_limit)) state = "BUSY";
  }
  return { state, card, estimate, policyVersion: installation.effective_version };
}

function requireOpen(state: CeilingState): void {
  if (state === "BUSY") throw new ContractError("AI_BUSY");
  if (state !== "OPEN") throw new ContractError("BUDGET_EXHAUSTED");
}

/**
 * Reserves one provider attempt, and with the first attempt the request itself, in the caller's transaction. The
 * caller holds lockReports, authorized the requester and ran recoverReportAttempts, so every ceiling is decided at
 * once or not at all.
 */
export async function admitReportAttempt(client: pg.PoolClient, input: { requestId: string; scopeId: string; accountId: string; userId: string; runtime: ActiveReportRuntime; prepared: PreparedReportRequest; now: Date }): Promise<string> {
  const earlier = await client.query<{ last: number; called: number; open: number }>(
    `SELECT COALESCE(max(attempt), 0)::int AS last, count(*) FILTER (WHERE dispatched_at IS NOT NULL)::int AS called, count(*) FILTER (WHERE state <> 'RELEASED')::int AS open
     FROM budget_reservations WHERE allowance_type = 'ai_attempt' AND report_request_id = $1`,
    [input.requestId],
  );
  const { last, called, open } = earlier.rows[0]!;
  // An attempt that may have been charged is never followed by another one.
  if (open > 0) throw new ContractError("CONFLICT");
  if (called >= MAX_REPORT_ATTEMPTS) throw new ContractError("BUDGET_EXHAUSTED");
  const ceilings = await reportCeilings(client, { ...input, newRequest: last === 0 });
  requireOpen(ceilings.state);
  if (last === 0 && !(await reserveCommandWith(client, { userId: input.userId, scopeId: input.scopeId, action: "generate_ai", requestIdentity: `report:${input.requestId}` }))) throw new ContractError("CONFLICT");
  const id = randomUUID();
  await client.query(
    `INSERT INTO budget_reservations (id, request_identity, scope_id, account_id, actor_user_id, allowance_type, reserved_quantity, state, estimate_version, operation_id, attempt,
                                      pricing_version, lease_until, created_at, updated_at, report_request_id, reserved_tokens, reserved_cost_micros)
     VALUES ($1, $2, $3, $4, $5, 'ai_attempt', 1, 'PENDING', $6, $7::text, $8, $9, $10, $11, $11, $12::uuid, $13, $14)`,
    [id, `report:${input.requestId}:${last + 1}`, input.scopeId, input.accountId, input.userId, ceilings.policyVersion, input.requestId, last + 1, ceilings.card!.version,
      new Date(input.now.getTime() + QUEUE_LEASE_MS), input.now, input.requestId, ceilings.estimate.tokens.toString(), ceilings.estimate.costMicros.toString()],
  );
  return id;
}

/** Marks the attempt as sent, before the call. The ceilings are checked again: one lowered while the job waited stops it. */
export async function markReportAttempt(client: pg.PoolClient, input: { reservationId: string; scopeId: string; userId: string; runtime: ActiveReportRuntime; prepared: PreparedReportRequest; now: Date }): Promise<void> {
  const ceilings = await reportCeilings(client, { ...input, newRequest: false, exceptReservationId: input.reservationId });
  requireOpen(ceilings.state);
  const marked = await client.query(
    `UPDATE budget_reservations SET dispatched_at = $2, lease_until = $3, updated_at = $2
     WHERE id = $1 AND state = 'PENDING' AND dispatched_at IS NULL AND lease_until > $2 AND pricing_version = $4 AND reserved_tokens >= $5 AND reserved_cost_micros >= $6`,
    [input.reservationId, input.now, new Date(input.now.getTime() + input.prepared.deadlineMs + RECORD_MS), ceilings.card!.version, ceilings.estimate.tokens.toString(), ceilings.estimate.costMicros.toString()],
  );
  if (marked.rowCount !== 1) throw new ContractError("CONFLICT");
}

interface Settled { id: string; scope_id: string; account_id: string; reserved_tokens: string }
async function writeLedger(client: pg.PoolClient, row: Settled, observed: string | null, source: "PROVIDER" | "ESTIMATE", detail: Record<string, unknown>): Promise<void> {
  await client.query(
    "INSERT INTO usage_ledger_entries (id, reservation_id, scope_id, account_id, estimated_usage, observed_usage, evidence_source, reconciliation) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)",
    [randomUUID(), row.id, row.scope_id, row.account_id, row.reserved_tokens, observed, source, JSON.stringify(detail)],
  );
}

/** Usage kept with a report. The money is this application's calculation from the recorded price list. */
export interface ReportUsage { inputTokens: number | null; outputTokens: number | null; costMicros: string; rateCardVersion: string }

/**
 * Settles one sent attempt from the provider's answer. Certainly free: released. Answered: counted at the reported
 * usage, or at the full reservation when none was reported. Anything else keeps the full reservation as UNCERTAIN.
 */
export async function settleReportAttempt(client: pg.PoolClient, input: { reservationId: string; provider: string; model: string; decoded: DecodedResult; now: Date }): Promise<ReportUsage | null> {
  const found = await client.query<Settled & { reserved_cost_micros: string; pricing_version: string; state: string; dispatched_at: Date | null }>(
    "SELECT id, scope_id, account_id, reserved_tokens::text, reserved_cost_micros::text, pricing_version, state, dispatched_at FROM budget_reservations WHERE id = $1 AND allowance_type = 'ai_attempt' FOR UPDATE",
    [input.reservationId],
  );
  const row = found.rows[0];
  if (!row || !row.dispatched_at || (row.state !== "PENDING" && row.state !== "UNCERTAIN")) throw new ContractError("CONFLICT");
  const { decoded, now } = input;
  const detail = { outcome: decoded.outcome, ...(decoded.requestId ? { requestId: decoded.requestId } : {}) };
  if (decoded.billing === "UNKNOWN") {
    await client.query("UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = $2 WHERE id = $1", [row.id, now]);
    return null;
  }
  if (decoded.billing === "NONE") {
    await client.query("UPDATE budget_reservations SET state = 'RELEASED', updated_at = $2 WHERE id = $1", [row.id, now]);
    await writeLedger(client, row, "0", decoded.outcome === "NOT_SENT" ? "ESTIMATE" : "PROVIDER", detail);
    return null;
  }
  const card = await rateCard(client, input, row.pricing_version, null);
  const usage = decoded.usage;
  const tokens = usage ? BigInt(usage.inputTokens) + BigInt(usage.outputTokens) : BigInt(row.reserved_tokens);
  const cost = usage && card ? usageCostMicros(card, usage) : BigInt(row.reserved_cost_micros);
  // The table needs positive amounts; an answered call counts as at least one unit even when zero was reported.
  await client.query(
    "UPDATE budget_reservations SET state = 'CONFIRMED', reserved_tokens = GREATEST($2::bigint, 1), reserved_cost_micros = GREATEST($3::bigint, 1), updated_at = $4 WHERE id = $1",
    [row.id, tokens.toString(), cost.toString(), now],
  );
  const settled: ReportUsage = { inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null, costMicros: cost.toString(), rateCardVersion: row.pricing_version };
  await writeLedger(client, row, usage ? tokens.toString() : null, usage ? "PROVIDER" : "ESTIMATE", { ...detail, ...settled });
  return settled;
}

/** Ends a request's allowance: unsent attempts are released, and so is the request count when nothing was ever sent. */
export async function closeReportAllowance(client: pg.PoolClient, input: { requestId: string; scopeId: string; now: Date; reason: string }): Promise<void> {
  const released = await client.query<Settled>(
    `UPDATE budget_reservations SET state = 'RELEASED', updated_at = $2 WHERE allowance_type = 'ai_attempt' AND report_request_id = $1 AND state = 'PENDING' AND dispatched_at IS NULL
     RETURNING id, scope_id, account_id, reserved_tokens::text`,
    [input.requestId, input.now],
  );
  for (const row of released.rows) await writeLedger(client, row, "0", "ESTIMATE", { outcome: "NOT_SENT", reason: input.reason });
  await client.query(
    `UPDATE budget_reservations SET updated_at = $3, state = CASE WHEN EXISTS (
         SELECT 1 FROM budget_reservations sent WHERE sent.allowance_type = 'ai_attempt' AND sent.report_request_id = $4 AND sent.dispatched_at IS NOT NULL
       ) THEN 'CONFIRMED'::reservation_state ELSE 'RELEASED'::reservation_state END
     WHERE scope_id = $1 AND request_identity = $2 AND allowance_type = 'generate_ai' AND state = 'PENDING'`,
    [input.scopeId, `report:${input.requestId}`, input.now, input.requestId],
  );
}

/**
 * Settles attempts whose lease ran out: never sent means released; sent means UNCERTAIN, and the report has failed.
 * Runs before every admission, so a lost worker cannot keep a place in the concurrency ceiling.
 */
export async function recoverReportAttempts(client: pg.PoolClient, now: Date): Promise<{ released: number; uncertain: number }> {
  const released = await client.query<Settled>(
    `UPDATE budget_reservations SET state = 'RELEASED', updated_at = $1 WHERE allowance_type = 'ai_attempt' AND state = 'PENDING' AND dispatched_at IS NULL AND lease_until <= $1
     RETURNING id, scope_id, account_id, reserved_tokens::text`,
    [now],
  );
  for (const row of released.rows) await writeLedger(client, row, "0", "ESTIMATE", { outcome: "NOT_SENT", reason: "LEASE_EXPIRED" });
  const uncertain = await client.query<{ report_request_id: string; scope_id: string }>(
    `UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = $1 WHERE allowance_type = 'ai_attempt' AND state = 'PENDING' AND dispatched_at IS NOT NULL AND lease_until <= $1
     RETURNING report_request_id, scope_id`,
    [now],
  );
  for (const row of uncertain.rows) {
    await client.query("UPDATE report_requests SET state = 'FAILED', failure_code = 'UNCERTAIN', updated_at = $2 WHERE id = $1 AND state IN ('QUEUED', 'RUNNING')", [row.report_request_id, now]);
    await closeReportAllowance(client, { requestId: row.report_request_id, scopeId: row.scope_id, now, reason: "UNCERTAIN" });
  }
  return { released: released.rowCount ?? 0, uncertain: uncertain.rowCount ?? 0 };
}
