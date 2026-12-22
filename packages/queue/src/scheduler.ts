import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { withTransaction } from "@ca/database";
import {
  COLLECTION_PURPOSES,
  DEFAULT_POLLING_POLICY,
  duePosts,
  postCadenceMs,
  purposeCadenceMs,
  runtimeFor,
  type CollectionPurpose,
  type CollectorRegistry,
  type CollectorRuntime,
  type PollingPolicy,
} from "@ca/domain";
import { COMMAND_ADMISSION_LOCK, listPollCandidates, outboundHold, providerAllowanceState, providerLimitsOpen, recoverStaleReservations, resetDiscoveryCheckpointWith, type AllowanceState } from "@ca/identity";
import { classifyOperationalError, writeLog } from "@ca/observability";
import { PURPOSE_JOB, collectionCoalesceKey, deterministicOperationId } from "./refresh.js";
import { enqueueWithin, releaseDeadJobs } from "./worker.js";

const SCHEDULER_LOCK = "irl.collection-scheduler";

export interface SchedulerOptions {
  pool: pg.Pool;
  boss: PgBoss;
  registry: CollectorRegistry;
  paidCollectionEnabled: boolean;
  /** The scoped system principal that owns scheduled work. */
  workerId: string;
  policy?: PollingPolicy;
  clock?: () => Date;
  /** Queue expiry for planned jobs; a dead worker's job is retried after this. */
  jobExpireSeconds?: number;
}

export interface TickResult {
  /** False when another scheduler holds the tick; this one did nothing. */
  ran: boolean;
  planned: Array<{ accountId: string; purpose: CollectionPurpose; operationId: string; newPass: boolean }>;
  skipped: Array<{ accountId: string; purpose: CollectionPurpose; reason: string; nextRunAt: string }>;
  releasedJobs: number;
  /** True when outside calls are on hold, so nothing was planned. */
  held?: boolean;
  recovered: { released: number; uncertain: number };
}

interface DueRow {
  account_id: string;
  scope_id: string;
  purpose: CollectionPurpose;
  next_run_at: Date;
  generation: number;
  connection_status: string;
  collection_not_before: Date | null;
  discovery_checkpoint: { pass?: number; nextCursor?: string | null; complete?: boolean } | null;
  binding_id: string | null;
  adapter_version: string | null;
}

/**
 * One scheduler tick. Only one scheduler runs a tick at a time (a second one returns `ran: false`), and
 * each planned slot has a deterministic operation id, so even a racing enqueue cannot duplicate work.
 * The schedule lives in the database: a restart resumes it, a missed run is planned once (no backfill),
 * and a disabled source, unavailable collector, exhausted or expired allowance, retry-after hold or
 * in-flight job plans nothing. A scheduler never substitutes another collector.
 */
export async function runSchedulerTick(options: SchedulerOptions): Promise<TickResult> {
  const clock = options.clock ?? (() => new Date());
  const policy = options.policy ?? DEFAULT_POLLING_POLICY;
  const now = clock();
  const recovered = await recoverStaleReservations(options.pool, { now });
  const result: TickResult = { ran: false, planned: [], skipped: [], releasedJobs: 0, recovered };
  await withTransaction(options.pool, async (client) => {
    const locked = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked", [SCHEDULER_LOCK]);
    if (!locked.rows[0]?.locked) return;
    result.ran = true;
    // Serialize enqueues with user refreshes so coalescing sees one consistent in-flight set.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [COMMAND_ADMISSION_LOCK]);
    result.releasedJobs = await releaseDeadJobs(client);
    // Nothing is planned while outside calls are on hold; due work stays due and runs once afterwards.
    if (await outboundHold(client)) { result.held = true; return; }
    await client.query(
      `INSERT INTO collection_schedules (account_id, scope_id, purpose, next_run_at)
       SELECT scope_accounts.id, scope_accounts.scope_id, purpose, $1
       FROM scope_accounts CROSS JOIN unnest($2::text[]) AS purpose
       WHERE scope_accounts.connection_status = 'ACTIVE'
         AND EXISTS (SELECT 1 FROM collector_bindings WHERE account_id = scope_accounts.id AND scope_id = scope_accounts.scope_id AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL)
       ON CONFLICT (account_id, purpose) DO NOTHING`,
      [now, COLLECTION_PURPOSES],
    );
    const due = await client.query<DueRow>(
      `SELECT schedules.account_id, schedules.scope_id, schedules.purpose, schedules.next_run_at,
              accounts.generation, accounts.connection_status, accounts.collection_not_before, accounts.discovery_checkpoint,
              binding.id AS binding_id, binding.adapter_version
       FROM collection_schedules schedules
       JOIN scope_accounts accounts ON accounts.id = schedules.account_id AND accounts.scope_id = schedules.scope_id
       JOIN scopes ON scopes.id = schedules.scope_id AND scopes.lifecycle = 'ACTIVE'
       LEFT JOIN LATERAL (
         SELECT id, adapter_version FROM collector_bindings
         WHERE account_id = accounts.id AND scope_id = accounts.scope_id AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL
         ORDER BY created_at DESC LIMIT 1
       ) binding ON true
       WHERE schedules.next_run_at <= $1
       ORDER BY schedules.next_run_at, schedules.account_id,
                CASE schedules.purpose WHEN 'POST_METRICS' THEN 0 WHEN 'DISCOVERY' THEN 1 ELSE 2 END
       LIMIT $2
       FOR UPDATE OF schedules SKIP LOCKED`,
      [now, policy.maxAccountsPerTick],
    );
    const allowances = new Map<string, AllowanceState>();
    const limitsOpen = new Map<string, boolean>();
    // One purpose per account per tick: one account never has two attempts competing for its single slot.
    const plannedAccounts = new Set<string>();
    for (const row of due.rows) {
      const cadence = purposeCadenceMs(policy, row.purpose);
      const skip = async (reason: string, nextRunAt: Date) => {
        await client.query(
          "UPDATE collection_schedules SET next_run_at = $3, last_outcome = $4, updated_at = $5 WHERE account_id = $1 AND purpose = $2",
          [row.account_id, row.purpose, nextRunAt, reason, now],
        );
        result.skipped.push({ accountId: row.account_id, purpose: row.purpose, reason, nextRunAt: nextRunAt.toISOString() });
      };
      if (row.connection_status !== "ACTIVE" || !row.adapter_version || !row.binding_id) { await skip("DISABLED", new Date(now.getTime() + cadence)); continue; }
      const source = options.registry.resolve(row.adapter_version);
      if (row.purpose === "POST_METRICS" && source?.available && source.definition.postMetrics.withDiscovery) { await skip("WITH_DISCOVERY", new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)); continue; }
      let runtime: CollectorRuntime;
      try {
        runtime = runtimeFor(options.registry, row.adapter_version, row.purpose);
      } catch {
        await skip("CAPABILITY_UNAVAILABLE", new Date(now.getTime() + cadence));
        continue;
      }
      // Keyed by adapter: a source with its own spending rule can be refused where another is not.
      if (!allowances.has(row.adapter_version)) allowances.set(row.adapter_version, await providerAllowanceState(client, { provider: runtime.definition.platform, paidCollectionEnabled: options.paidCollectionEnabled, now, ...(runtime.spending ? { spending: runtime.spending } : {}) }));
      const allowance = allowances.get(row.adapter_version)!;
      // Exhausted or expired credit stops automation visibly; nothing is bought and no other collector runs.
      if (allowance !== "AVAILABLE") { await skip(`BUDGET_PAUSED_${allowance}`, new Date(now.getTime() + cadence)); continue; }
      if (!limitsOpen.has(row.scope_id)) limitsOpen.set(row.scope_id, await providerLimitsOpen(client, { scopeId: row.scope_id }));
      if (!limitsOpen.get(row.scope_id)) { await skip("BUDGET_PAUSED_LIMITS", new Date(now.getTime() + cadence)); continue; }
      if (row.collection_not_before && row.collection_not_before.getTime() > now.getTime()) { await skip("RATE_LIMITED", row.collection_not_before); continue; }
      if (plannedAccounts.has(row.account_id)) { await skip("ACCOUNT_BUSY", new Date(now.getTime() + 60_000)); continue; }
      const coalesceKey = collectionCoalesceKey(row.account_id, row.purpose);
      // Any collection in flight for the account, whatever its purpose, defers this one.
      const flying = await client.query(
        "SELECT 1 FROM application_jobs WHERE scope_id = $1 AND coalesce_key = ANY($2::text[]) AND state IN ('PENDING', 'RUNNING')",
        [row.scope_id, COLLECTION_PURPOSES.map((purpose) => collectionCoalesceKey(row.account_id, purpose))],
      );
      if ((flying.rowCount ?? 0) > 0) { await skip("IN_FLIGHT", new Date(now.getTime() + policy.busyRetryMs)); continue; }
      const nextRunAt = new Date(now.getTime() + cadence);
      let newPass = false;
      if (row.purpose === "POST_METRICS") {
        const candidates = await listPollCandidates(client, { scopeId: row.scope_id, accountId: row.account_id, now, maxPostAgeMs: policy.maxPostAgeMs });
        if (duePosts(policy, { now, posts: candidates, limit: 1 }).length === 0) {
          // Sleep until the earliest post becomes due again, but at least one short cadence ahead.
          const next = candidates
            .map((post) => post.lastObservedAt ? post.lastObservedAt.getTime() + (postCadenceMs(policy, { publishedAt: post.publishedAt, now }) ?? cadence) : now.getTime())
            .reduce((earliest, time) => Math.min(earliest, time), now.getTime() + cadence);
          await skip("NOTHING_DUE", new Date(Math.max(next, now.getTime() + 60_000)));
          continue;
        }
      } else if (row.purpose === "DISCOVERY") {
        // A finished pass restarts from the top. So does a pass whose last three pages all failed, rather than
        // refetching a page that cannot be stored. A successful page pulls the next one forward itself
        // (finishDiscoveryRun); failures wait for the discovery cadence, so a failing page cannot drain credit.
        const recent = await client.query<{ state: string }>(
          `SELECT state FROM collection_runs WHERE account_id = $1 AND purpose = 'DISCOVERY' AND NOT (result_counts ? 'idle')
           ORDER BY started_at DESC NULLS LAST, id DESC LIMIT 3`,
          [row.account_id],
        );
        const stuck = row.discovery_checkpoint?.nextCursor && recent.rows.length === 3 && recent.rows.every((run) => run.state === "FAILED");
        if (row.discovery_checkpoint?.complete || stuck) {
          newPass = true;
          await client.query("SAVEPOINT discovery_reset");
          try {
            await resetDiscoveryCheckpointWith(client, { workerId: options.workerId, scopeId: row.scope_id, accountId: row.account_id, bindingId: row.binding_id, generation: row.generation });
            await client.query("RELEASE SAVEPOINT discovery_reset");
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT discovery_reset");
            await skip("DISCOVERY_RESET_FAILED", nextRunAt);
            continue;
          }
        }
      }
      // The slot and planning time name the operation; the in-flight coalescing index is the overlap guard.
      const operationId = deterministicOperationId(JSON.stringify(["scheduled", row.scope_id, row.account_id, row.purpose, row.next_run_at.toISOString(), now.toISOString()]));
      await client.query("SAVEPOINT scheduled_enqueue");
      let sent: boolean;
      try {
        sent = await enqueueWithin(options.boss, client, { operationId, scopeId: row.scope_id, kind: PURPOSE_JOB[row.purpose], accountId: row.account_id, generation: row.generation }, { coalesceKey, expireInSeconds: options.jobExpireSeconds ?? 300 });
        await client.query("RELEASE SAVEPOINT scheduled_enqueue");
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT scheduled_enqueue");
        if ((error as { code?: string }).code !== "23505") throw error;
        await skip("IN_FLIGHT", new Date(now.getTime() + policy.busyRetryMs));
        continue;
      }
      if (!sent) {
        await skip("ALREADY_DONE", nextRunAt);
        continue;
      }
      await client.query(
        "UPDATE collection_schedules SET next_run_at = $3, last_planned_at = $4, last_operation_id = $5, last_outcome = 'PLANNED', updated_at = $4 WHERE account_id = $1 AND purpose = $2",
        [row.account_id, row.purpose, nextRunAt, now, operationId],
      );
      plannedAccounts.add(row.account_id);
      result.planned.push({ accountId: row.account_id, purpose: row.purpose, operationId, newPass });
    }
  });
  return result;
}

export interface SchedulerRuntime {
  stop(): Promise<void>;
}

/** Runs ticks one after another, `intervalMs` apart. State is in the database, so a restart loses nothing. */
export function startCollectionScheduler(options: SchedulerOptions & { intervalMs: number }): SchedulerRuntime {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  const tick = () => {
    if (stopped) return;
    running = runSchedulerTick(options).then(() => undefined, (error: unknown) => {
      writeLog({ service: "worker", operationId: "scheduler", outcome: "failed", errorClass: classifyOperationalError(error), message: error instanceof Error ? error.name : "Error" });
    }).then(() => {
      // The next tick is scheduled only after this one ends, so slow ticks never pile up.
      if (!stopped) timer = setTimeout(tick, options.intervalMs);
    });
  };
  tick();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
