import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import {
  ANALYTICS_ALGORITHM, ANALYTICS_SCHEMA, REPORT_POLICY_VERSION, REPORT_PROMPT_VERSION, REPORT_SCHEMA_VERSION, canDispatch, prepareReportRequest, readReport, reportCacheKey, sameEvidence,
  type ActiveReportRuntime, type BundleRefusal, type DecodedResult, type EvidenceBundle, type PreparedReportRequest, type ReportDocument, type ReportFailure, type ReportRuntime, type ReportSubject,
} from "@ca/domain";
import { authorize, roleAllows, type ActorAccess } from "./access.js";
import { assertOutboundAllowed, outboundHold } from "./outbound.js";
import { MAX_REPORT_ATTEMPTS, admitReportAttempt, closeReportAllowance, lockReports, markReportAttempt, recoverReportAttempts, reportCeilings, settleReportAttempt, type CeilingState, type ReportUsage } from "./report-budget.js";
import { loadReportEvidence } from "./report-evidence.js";

/** Why a request ended without a report. Nothing shaped like a report is stored for any of them. */
export type RequestFailure = ReportFailure | "ACCESS_LOST" | "SOURCE_REMOVED" | "EVIDENCE_CHANGED" | "POLICY_BLOCKED" | "SETTINGS_CHANGED" | "AI_OFF" | "LIMIT_REACHED" | "WORKER_FAILED";
/** DELETED: the report was removed by a person. The request stays without its evidence, for the usage rows. */
export type RequestState = "QUEUED" | "RUNNING" | "READY" | "FAILED" | "DELETED";
const ended = (state: RequestState): boolean => state !== "QUEUED" && state !== "RUNNING";
export interface ReportTicket { requestId: string | null; reportId: string | null; status: "QUEUED" | "COALESCED" | "CACHED" | "REPLAYED" }

/** A provider may ask for a pause up to this long; a longer one ends the report instead. */
const LONGEST_PAUSE_SECONDS = 300;

const REFUSAL: Record<BundleRefusal, ConstructorParameters<typeof ContractError>[0]> = { POLICY_BLOCKED: "AI_POLICY_BLOCKED", NO_EVIDENCE: "AI_NO_EVIDENCE", TOO_LARGE: "VALIDATION_ERROR", CROSS_SCOPE: "CONFLICT", UNKNOWN_LINEAGE: "CONFLICT", INVALID_FACT: "CONFLICT" };
const subjectId = (subject: ReportSubject): string => subject.type === "post" ? subject.postId : subject.accountId;
const audit = (client: pg.PoolClient, scopeId: string, actorUserId: string, action: string, targetIds: string[]) => insertAuditEvent(client, { scopeId, actorUserId, action, targetIds, operationId: randomUUID() });

export interface AcceptInput { actorUserId: string; scopeId: string; operationId: string; subject: ReportSubject; runtime: ReportRuntime; now: Date }
export type Accepted = ReportTicket & { job?: { accountId: string; generation: number; cacheKey: string } };

/**
 * Decides one request in the caller's transaction: replay, stored report, join of the same work in flight, or a new
 * request with its first attempt reserved. The caller queues the job in the same transaction when `job` is set.
 * `reserve: false` makes every check and changes nothing.
 */
export async function acceptReportRequest(client: pg.PoolClient, input: AcceptInput, options: { reserve: boolean }): Promise<Accepted> {
  const { actorUserId, scopeId, runtime, now } = input;
  if (options.reserve) await lockReports(client);
  await authorize(client, actorUserId, scopeId, "generate_ai");
  if (!canDispatch(runtime)) throw new ContractError("CAPABILITY_UNAVAILABLE");
  await assertOutboundAllowed(client);
  const replay = await client.query<{ id: string; report_id: string | null; requested_by_user_id: string; same: boolean }>(
    "SELECT id, report_id, requested_by_user_id, subject = $3::jsonb AS same FROM report_requests WHERE scope_id = $1 AND operation_id = $2", [scopeId, input.operationId, JSON.stringify(input.subject)]);
  if (replay.rows[0]) {
    if (replay.rows[0].requested_by_user_id !== actorUserId || !replay.rows[0].same) throw new ContractError("CONFLICT");
    return { requestId: replay.rows[0].id, reportId: replay.rows[0].report_id, status: "REPLAYED" };
  }
  const { result, accountId, generation } = await loadReportEvidence(client, { scopeId, subject: input.subject, now });
  if (!result.ok) throw new ContractError(REFUSAL[result.reason]);
  const { bundle, fingerprint } = result;
  const cacheKey = reportCacheKey({ bundle, provider: runtime.provider, model: runtime.model });
  const stored = await client.query<{ id: string }>("SELECT id FROM analysis_reports WHERE scope_id = $1 AND input_hash = $2 AND evidence_hash = $3 AND state = 'READY'", [scopeId, cacheKey, fingerprint]);
  if (stored.rows[0]) {
    if (options.reserve) await audit(client, scopeId, actorUserId, "report.reuse", [stored.rows[0].id]);
    return { requestId: null, reportId: stored.rows[0].id, status: "CACHED" };
  }
  const inFlight = await client.query<{ id: string }>("SELECT id FROM report_requests WHERE scope_id = $1 AND cache_key = $2 AND state IN ('QUEUED', 'RUNNING')", [scopeId, cacheKey]);
  if (inFlight.rows[0]) {
    if (options.reserve) await audit(client, scopeId, actorUserId, "report.join", [inFlight.rows[0].id]);
    return { requestId: inFlight.rows[0].id, reportId: null, status: "COALESCED" };
  }
  const prepared = prepareReportRequest(runtime.provider, runtime.model, bundle);
  if (!options.reserve) return { requestId: null, reportId: null, status: "QUEUED" };
  const requestId = randomUUID();
  await client.query(
    `INSERT INTO report_requests (id, scope_id, account_id, requested_by_user_id, operation_id, subject, subject_id, account_generation, as_of, knowledge_cutoff_at, evidence, evidence_hash, cache_key, provider, model, state, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, 'QUEUED', $16, $16)`,
    [requestId, scopeId, accountId, actorUserId, input.operationId, JSON.stringify(input.subject), subjectId(input.subject), generation, bundle.asOf, bundle.knowledgeCutoffAt, JSON.stringify(bundle), fingerprint, cacheKey, runtime.provider, runtime.model, now],
  );
  await admitReportAttempt(client, { requestId, scopeId, accountId, userId: actorUserId, runtime, prepared, now });
  await audit(client, scopeId, actorUserId, "report.request", [requestId]);
  return { requestId, reportId: null, status: "QUEUED", job: { accountId, generation, cacheKey } };
}

interface RequestRow { id: string; scope_id: string; account_id: string; requested_by_user_id: string; subject: ReportSubject; account_generation: number; as_of: Date; knowledge_cutoff_at: Date; evidence_hash: string | null; cache_key: string | null; provider: string; model: string; state: RequestState; not_before: Date | null }

async function lockedRequest(client: pg.PoolClient, requestId: string, scopeId: string): Promise<RequestRow | undefined> {
  const found = await client.query<RequestRow>("SELECT id, scope_id, account_id, requested_by_user_id, subject, account_generation, as_of, knowledge_cutoff_at, evidence_hash, cache_key, provider, model, state, not_before FROM report_requests WHERE id = $1 AND scope_id = $2 FOR UPDATE", [requestId, scopeId]);
  return found.rows[0];
}

async function fail(client: pg.PoolClient, row: Pick<RequestRow, "id" | "scope_id" | "requested_by_user_id">, code: RequestFailure, now: Date): Promise<void> {
  await client.query("UPDATE report_requests SET state = 'FAILED', failure_code = $2, updated_at = $3 WHERE id = $1 AND state IN ('QUEUED', 'RUNNING')", [row.id, code, now]);
  await closeReportAllowance(client, { requestId: row.id, scopeId: row.scope_id, now, reason: code });
  await audit(client, row.scope_id, row.requested_by_user_id, "report.failed", [row.id]);
}

/**
 * Everything that can have changed since the request was accepted: the requester's access, the post and account, their
 * generation, the source policy, every fact, and who would write the report. Returns the rebuilt evidence, or the reason to stop.
 */
async function recheck(client: pg.PoolClient, row: RequestRow, input: { runtime: ReportRuntime; allowedHostedDomains?: string[]; now: Date }, phase: "BEFORE_CALL" | "AFTER_CALL"): Promise<{ bundle: EvidenceBundle } | { stop: RequestFailure }> {
  if (!canDispatch(input.runtime)) return { stop: "AI_OFF" };
  if (phase === "BEFORE_CALL" && await outboundHold(client)) return { stop: "AI_OFF" };
  try { await authorize(client, row.requested_by_user_id, row.scope_id, "generate_ai", input.allowedHostedDomains); }
  catch (error) { if (error instanceof ContractError) return { stop: "ACCESS_LOST" }; throw error; }
  let evidence;
  try { evidence = await loadReportEvidence(client, { scopeId: row.scope_id, subject: row.subject, now: input.now, boundary: { asOf: row.as_of, knowledgeCutoffAt: row.knowledge_cutoff_at } }); }
  catch (error) { if (error instanceof ContractError) return { stop: "SOURCE_REMOVED" }; throw error; }
  if (!evidence.result.ok) return { stop: evidence.result.reason === "POLICY_BLOCKED" ? "POLICY_BLOCKED" : "EVIDENCE_CHANGED" };
  // The generation is part of the fingerprint, so a disconnect or reconnect also lands here.
  if (evidence.result.fingerprint !== row.evidence_hash) return { stop: "EVIDENCE_CHANGED" };
  if (reportCacheKey({ bundle: evidence.result.bundle, provider: input.runtime.provider, model: input.runtime.model }) !== row.cache_key) return { stop: "SETTINGS_CHANGED" };
  return { bundle: evidence.result.bundle };
}

export type AttemptStart = { action: "DONE" } | { action: "WAIT" } | { action: "CALL"; reservationId: string; prepared: PreparedReportRequest };
export interface AttemptInput { requestId: string; scopeId: string; runtime: ReportRuntime; allowedHostedDomains?: string[]; now: Date }

/**
 * Claims the one permitted call. The attempt is marked as sent in this transaction, before anything is sent, so a
 * second worker, a redelivered job or a restart finds it marked and never sends it again.
 */
export async function beginReportAttempt(pool: pg.Pool, input: AttemptInput): Promise<AttemptStart> {
  return withTransaction(pool, async (client) => {
    await lockReports(client);
    await recoverReportAttempts(client, input.now);
    const row = await lockedRequest(client, input.requestId, input.scopeId);
    if (!row || ended(row.state)) return { action: "DONE" as const };
    const last = (await client.query<{ id: string; state: string; dispatched_at: Date | null }>("SELECT id, state, dispatched_at FROM budget_reservations WHERE allowance_type = 'ai_attempt' AND report_request_id = $1 ORDER BY attempt DESC LIMIT 1", [row.id])).rows[0];
    if (last?.state === "PENDING" && last.dispatched_at) return { action: "WAIT" as const };
    if (row.not_before && row.not_before > input.now) return { action: "WAIT" as const };
    const checked = await recheck(client, row, input, "BEFORE_CALL");
    if ("stop" in checked) { await fail(client, row, checked.stop, input.now); return { action: "DONE" as const }; }
    const runtime = input.runtime as ActiveReportRuntime;
    const prepared = prepareReportRequest(runtime.provider, runtime.model, checked.bundle);
    try {
      const reservationId = last?.state === "PENDING" ? last.id : await admitReportAttempt(client, { requestId: row.id, scopeId: row.scope_id, accountId: row.account_id, userId: row.requested_by_user_id, runtime, prepared, now: input.now });
      await markReportAttempt(client, { reservationId, scopeId: row.scope_id, userId: row.requested_by_user_id, runtime, prepared, now: input.now });
      await client.query("UPDATE report_requests SET state = 'RUNNING', updated_at = $2 WHERE id = $1", [row.id, input.now]);
      return { action: "CALL" as const, reservationId, prepared };
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      if (error.code === "AI_BUSY") return { action: "WAIT" as const };
      await fail(client, row, "LIMIT_REACHED", input.now);
      return { action: "DONE" as const };
    }
  });
}

/**
 * Records one answer. The charge is settled first, whatever happens to the report. The report is stored only when the
 * requester, source and evidence still hold, so a late answer cannot bring back a removed post or a lost membership.
 */
export async function finishReportAttempt(pool: pg.Pool, input: AttemptInput & { reservationId: string; decoded: DecodedResult; mayRetry: boolean }): Promise<{ state: RequestState | "GONE" }> {
  return withTransaction(pool, async (client) => {
    await lockReports(client);
    const row = await lockedRequest(client, input.requestId, input.scopeId);
    if (!row) return { state: "GONE" as const };
    const usage = await settleReportAttempt(client, { reservationId: input.reservationId, provider: row.provider, model: row.model, decoded: input.decoded, now: input.now });
    // Recovery may already have closed the request; the charge is settled above and nothing else changes.
    if (row.state !== "RUNNING") return { state: row.state };
    const pause = input.decoded.retryAfterSeconds ?? 0;
    if ((input.decoded.outcome === "RATE_LIMITED" || input.decoded.outcome === "NOT_SENT") && input.mayRetry && pause <= LONGEST_PAUSE_SECONDS) {
      const called = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM budget_reservations WHERE allowance_type = 'ai_attempt' AND report_request_id = $1 AND dispatched_at IS NOT NULL", [row.id]);
      if (called.rows[0]!.count < MAX_REPORT_ATTEMPTS) {
        await client.query("UPDATE report_requests SET state = 'QUEUED', updated_at = $2, not_before = $3 WHERE id = $1", [row.id, input.now, pause > 0 ? new Date(input.now.getTime() + pause * 1000) : null]);
        return { state: "QUEUED" as const };
      }
    }
    const checked = await recheck(client, row, input, "AFTER_CALL");
    if ("stop" in checked) { await fail(client, row, checked.stop, input.now); return { state: "FAILED" as const }; }
    const read = readReport(input.decoded, checked.bundle);
    if (!read.ok) { await fail(client, row, read.reason, input.now); return { state: "FAILED" as const }; }
    const reportId = randomUUID();
    await client.query(
      `INSERT INTO analysis_reports (id, scope_id, subject_type, subject_id, requested_by_user_id, facts_schema_version, algorithm_version, evidence_snapshot_ids, as_of, knowledge_cutoff_at, provider, model,
                                     template_version, input_hash, state, validated_output, usage, evidence, evidence_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, 'READY', $15::jsonb, $16::jsonb, $17::jsonb, $18, $19)`,
      [reportId, row.scope_id, row.subject.type, subjectId(row.subject), row.requested_by_user_id, ANALYTICS_SCHEMA, ANALYTICS_ALGORITHM, JSON.stringify([...new Set(checked.bundle.facts.flatMap((fact) => fact.snapshotIds))].sort()),
        row.as_of, row.knowledge_cutoff_at, row.provider, row.model, `${REPORT_PROMPT_VERSION}/${REPORT_SCHEMA_VERSION}`, row.cache_key, JSON.stringify(read.report), JSON.stringify(usage ?? {}), JSON.stringify(checked.bundle), row.evidence_hash, input.now],
    );
    await client.query("UPDATE report_requests SET state = 'READY', report_id = $2, updated_at = $3 WHERE id = $1", [row.id, reportId, input.now]);
    await closeReportAllowance(client, { requestId: row.id, scopeId: row.scope_id, now: input.now, reason: "READY" });
    await audit(client, row.scope_id, row.requested_by_user_id, "report.ready", [reportId]);
    return { state: "READY" as const };
  });
}

/** Closes a request whose job ended without running it. A call in flight is left to its own answer or lease. */
export async function abandonReportRequest(client: pg.PoolClient, input: { requestId: string; scopeId: string; code: RequestFailure; now: Date }): Promise<void> {
  const row = await lockedRequest(client, input.requestId, input.scopeId);
  if (!row || ended(row.state)) return;
  const calling = await client.query("SELECT 1 FROM budget_reservations WHERE allowance_type = 'ai_attempt' AND report_request_id = $1 AND state = 'PENDING' AND dispatched_at IS NOT NULL", [row.id]);
  if (calling.rowCount === 0) await fail(client, row, input.code, input.now);
}

export type ReportAvailability = { status: "ON" } | { status: "OFF"; reason: "AI_DISABLED" | "LIVE_DISPATCH_OFF" | "OUTBOUND_HOLD" | Exclude<CeilingState, "OPEN" | "BUSY"> } | { status: "BUSY" };
async function availability(client: pg.PoolClient, input: { scopeId: string; userId: string; runtime: ReportRuntime; now: Date }): Promise<ReportAvailability> {
  if (input.runtime.mode === "OFF") return { status: "OFF", reason: input.runtime.reason };
  if (!canDispatch(input.runtime)) return { status: "OFF", reason: "AI_DISABLED" };
  if (await outboundHold(client)) return { status: "OFF", reason: "OUTBOUND_HOLD" };
  const { state } = await reportCeilings(client, { ...input, runtime: input.runtime, newRequest: true });
  return state === "OPEN" ? { status: "ON" } : state === "BUSY" ? { status: "BUSY" } : { status: "OFF", reason: state };
}

export type SubjectView = ReportSubject & { label: string; accountLabel: string | null; removed: boolean };
const SUBJECT_COLUMNS = (alias: string) => `(SELECT COALESCE(posts.manual_dedup_key, 'Post ' || posts.external_post_id) FROM posts WHERE posts.id = ${alias}.subject_id AND posts.scope_id = ${alias}.scope_id) AS post_label,
  (SELECT posts.deletion_state FROM posts WHERE posts.id = ${alias}.subject_id AND posts.scope_id = ${alias}.scope_id) AS deletion_state,
  (SELECT COALESCE(accounts.display_handle, accounts.display_name) FROM scope_accounts accounts WHERE accounts.scope_id = ${alias}.scope_id AND accounts.id = COALESCE((SELECT posts.account_id FROM posts WHERE posts.id = ${alias}.subject_id AND posts.scope_id = ${alias}.scope_id), ${alias}.subject_id)) AS account_label,
  (SELECT accounts.connection_status::text FROM scope_accounts accounts WHERE accounts.scope_id = ${alias}.scope_id AND accounts.id = COALESCE((SELECT posts.account_id FROM posts WHERE posts.id = ${alias}.subject_id AND posts.scope_id = ${alias}.scope_id), ${alias}.subject_id)) AS account_status`;
interface SubjectRow { post_label: string | null; deletion_state: string | null; account_label: string | null; account_status: string | null }
function subjectView(subject: ReportSubject, row: SubjectRow): SubjectView {
  const accountGone = row.account_status === null || row.account_status === "DELETING";
  // The name of something removed goes with it.
  if (accountGone || (subject.type === "post" && row.deletion_state !== "ACTIVE")) return { ...subject, label: subject.type === "post" ? "removed post" : "removed account", accountLabel: null, removed: true };
  return subject.type === "post"
    ? { ...subject, label: row.post_label ?? "Post", accountLabel: row.account_label, removed: false }
    : { ...subject, label: row.account_label ?? "Account", accountLabel: row.account_label, removed: false };
}

export interface ReportListItem { reportId: string; subject: SubjectView | null; asOf: string; generatedAt: string; provider: string | null; model: string | null }
export interface RequestListItem { requestId: string; state: Exclude<RequestState, "READY" | "DELETED">; failure: RequestFailure | null; subject: SubjectView; requestedAt: string; updatedAt: string; mine: boolean }
export interface ReportOverview {
  availability: ReportAvailability;
  /** The provider and model reports would go to; null while no model can be called. */
  writer: { provider: string; model: string } | null;
  policy: { version: string };
  requests: RequestListItem[];
  reports: ReportListItem[];
}

const LISTED = 20;
export async function listScopeReports(pool: pg.Pool, input: { actorUserId: string; scopeId: string; runtime: ReportRuntime; now?: Date }): Promise<ReportOverview> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const requests = await client.query<SubjectRow & { id: string; state: RequestListItem["state"]; failure_code: RequestFailure | null; subject: ReportSubject; created_at: Date; updated_at: Date; requested_by_user_id: string }>(
      `SELECT id, state, failure_code, subject, created_at, updated_at, requested_by_user_id, ${SUBJECT_COLUMNS("report_requests")} FROM report_requests
       WHERE scope_id = $1 AND state IN ('QUEUED', 'RUNNING', 'FAILED') AND (state <> 'FAILED' OR updated_at > $2::timestamptz - interval '7 days')
         AND (state <> 'FAILED' OR NOT EXISTS (SELECT 1 FROM report_requests later WHERE later.scope_id = report_requests.scope_id AND later.subject = report_requests.subject AND later.created_at > report_requests.created_at))
       ORDER BY created_at DESC, id LIMIT ${LISTED}`, [input.scopeId, now]);
    const reports = await client.query<SubjectRow & { id: string; subject: ReportSubject | null; as_of: Date; created_at: Date; provider: string | null; model: string | null }>(
      `SELECT id, evidence -> 'subject' AS subject, as_of, created_at, provider, model, ${SUBJECT_COLUMNS("analysis_reports")} FROM analysis_reports WHERE scope_id = $1 ORDER BY created_at DESC, id LIMIT ${LISTED}`, [input.scopeId]);
    return {
      availability: await availability(client, { scopeId: input.scopeId, userId: input.actorUserId, runtime: input.runtime, now }),
      writer: input.runtime.mode === "OFF" ? null : { provider: input.runtime.provider, model: input.runtime.model },
      policy: { version: REPORT_POLICY_VERSION },
      requests: requests.rows.map((row) => ({ requestId: row.id, state: row.state, failure: row.failure_code, subject: subjectView(row.subject, row), requestedAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), mine: row.requested_by_user_id === input.actorUserId })),
      reports: reports.rows.map((row) => ({ reportId: row.id, subject: row.subject ? subjectView(row.subject, row) : null, asOf: row.as_of.toISOString(), generatedAt: row.created_at.toISOString(), provider: row.provider, model: row.model })),
    };
  });
}

/** NEWER_DATA and SOURCES_CHANGED mean the text describes older evidence. CURRENT says only that nothing newer is stored. */
export type ReportFreshness = "CURRENT" | "NEWER_DATA" | "SOURCES_CHANGED";
export type ReportView = { /** Whether this reader may delete it. */ mayDelete: boolean } & (
  | { kind: "FACTS"; reportId: string; facts: unknown }
  | { kind: "WITHDRAWN"; reportId: string; subject: SubjectView; generatedAt: string }
  | {
    kind: "REPORT"; reportId: string; subject: SubjectView; report: ReportDocument;
    /** Decides what the reply count is called. */
    platform: string | null;
    facts: EvidenceBundle["facts"]; limitations: string[]; sources: EvidenceBundle["sources"]; analysis: EvidenceBundle["analysis"]; policyVersion: string; template: string;
    /** When the text was written. The three times below it are about the data. */
    generatedAt: string; asOf: string; latestObservedAt: string | null; knowledgeCutoffAt: string;
    freshness: ReportFreshness; lastCollectionFailedAt: string | null; provider: string; model: string; usage: Partial<ReportUsage>;
  });

const mayDelete = (access: ActorAccess, requestedBy: string): boolean => roleAllows(access.role, requestedBy === access.userId ? "delete_own_report" : "delete_report");

/** One stored report for a current reader of the scope. A report about a removed post or account shows no content. */
export async function readScopeReport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; reportId: string; now?: Date }): Promise<ReportView> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    const access = await authorize(client, input.actorUserId, input.scopeId, "read");
    const found = await client.query<SubjectRow & { account_platform: string | null; subject_id: string; requested_by_user_id: string; evidence: EvidenceBundle | null; evidence_hash: string | null; validated_output: unknown; created_at: Date; provider: string; model: string; template_version: string; usage: Partial<ReportUsage> }>(
      `SELECT subject_id, requested_by_user_id, evidence, evidence_hash, validated_output, created_at, provider, model, template_version, usage, (SELECT platform::text FROM scope_accounts WHERE scope_accounts.scope_id = analysis_reports.scope_id AND scope_accounts.id::text = analysis_reports.evidence ->> 'accountId') AS account_platform, ${SUBJECT_COLUMNS("analysis_reports")} FROM analysis_reports WHERE id = $1 AND scope_id = $2 AND state = 'READY'`, [input.reportId, input.scopeId]);
    const row = found.rows[0];
    if (!row) throw new ContractError("NOT_FOUND");
    // Calculations saved before AI reports are always about one post.
    const subject = subjectView(row.evidence?.subject ?? { type: "post", postId: row.subject_id }, row);
    const generatedAt = row.created_at.toISOString(), shared = { reportId: input.reportId, mayDelete: mayDelete(access, row.requested_by_user_id) };
    if (subject.removed) return { kind: "WITHDRAWN", ...shared, subject, generatedAt };
    if (!row.evidence) return { kind: "FACTS", ...shared, facts: row.validated_output };
    const bundle = row.evidence;
    const { result } = await loadReportEvidence(client, { scopeId: input.scopeId, subject: bundle.subject, now });
    const runs = await client.query<{ failed_at: Date | null }>("SELECT CASE WHEN state = 'FAILED' THEN COALESCE(finished_at, started_at, created_at) END AS failed_at FROM collection_runs WHERE account_id = $1 AND scope_id = $2 AND purpose IS NOT NULL ORDER BY created_at DESC, id LIMIT 1", [bundle.accountId, input.scopeId]);
    return {
      kind: "REPORT", ...shared, subject, platform: bundle.platform ?? row.account_platform, report: row.validated_output as ReportDocument, facts: bundle.facts, limitations: bundle.limitations, sources: bundle.sources, analysis: bundle.analysis, policyVersion: bundle.policyVersion, template: row.template_version,
      generatedAt, asOf: bundle.asOf, latestObservedAt: bundle.latestObservedAt, knowledgeCutoffAt: bundle.knowledgeCutoffAt,
      freshness: !result.ok ? "SOURCES_CHANGED" : sameEvidence(result.bundle, bundle, row.evidence_hash ?? "") ? "CURRENT" : "NEWER_DATA",
      lastCollectionFailedAt: runs.rows[0]?.failed_at?.toISOString() ?? null, provider: row.provider, model: row.model, usage: row.usage,
    };
  });
}

/**
 * Removes one stored report for good: its text, its evidence, and the evidence kept with its request. The person who
 * asked for it may do this, and whoever manages the scope. Usage rows are not touched, so no allowance comes back. A
 * report deleted here before answers ALREADY_GONE, so a repeated click is harmless.
 */
export async function deleteScopeReport(pool: pg.Pool, input: { actorUserId: string; scopeId: string; reportId: string; now?: Date }): Promise<{ status: "DELETED" | "ALREADY_GONE" }> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    // The same lock as accepting and finishing a report, so nobody is answered with a report that is being removed.
    await lockReports(client);
    const access = await authorize(client, input.actorUserId, input.scopeId, "delete_own_report");
    const found = await client.query<{ requested_by_user_id: string }>("SELECT requested_by_user_id FROM analysis_reports WHERE id = $1 AND scope_id = $2 FOR UPDATE", [input.reportId, input.scopeId]);
    if (!found.rows[0]) {
      const before = await client.query("SELECT 1 FROM audit_events WHERE scope_id = $1 AND action = 'report.delete' AND target_ids ->> 0 = $2 LIMIT 1", [input.scopeId, input.reportId]);
      if (before.rowCount === 0) throw new ContractError("NOT_FOUND");
      return { status: "ALREADY_GONE" as const };
    }
    if (!mayDelete(access, found.rows[0].requested_by_user_id)) throw new ContractError("INSUFFICIENT_ROLE");
    const requests = await client.query<{ id: string }>(
      "UPDATE report_requests SET state = 'DELETED', report_id = NULL, evidence = NULL, evidence_hash = NULL, cache_key = NULL, updated_at = $3 WHERE report_id = $1 AND scope_id = $2 RETURNING id",
      [input.reportId, input.scopeId, now]);
    await client.query("DELETE FROM analysis_reports WHERE id = $1 AND scope_id = $2", [input.reportId, input.scopeId]);
    await audit(client, input.scopeId, input.actorUserId, "report.delete", [input.reportId, ...requests.rows.map((row) => row.id)]);
    return { status: "DELETED" as const };
  });
}
