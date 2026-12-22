import type pg from "pg";
import { ContractError, SchemaError } from "@ca/contracts";
import {
  DEFAULT_POLLING_POLICY,
  duePosts,
  postCadenceMs,
  postFieldsForAge,
  ProviderAnswerError,
  ProviderCallError,
  ProviderNotSentError,
  runtimeFor,
  type CollectionPurpose,
  type CollectorRegistry,
  type CollectorRuntime,
  type CollectorSession,
  type MetricDraft,
  type PollingPolicy,
  type ProviderResponseMeta,
} from "@ca/domain";
import {
  AccountBusyError,
  UncertainUsageError,
  admitProviderAttempt,
  captureCollectionResponse,
  commitAccountMetrics,
  commitDiscoveryPage,
  commitPostMetrics,
  failCollectionRun,
  finishDiscoveryRun,
  finishIdleRun,
  listPollCandidates,
  loadCollectionTarget,
  markReservationDispatched,
  noteProviderResponse,
  openCollectionRun,
  reconcileReservation,
  resetDiscoveryCheckpoint,
  settleProviderFailure,
  type CollectionTarget,
  type LoadedTarget,
} from "@ca/identity";
import { PermanentJobError, TransientJobError, type JobCommand, type JobKind } from "./command.js";
import { record } from "./record.js";
import type { JobContext, JobHandler } from "./worker.js";

export interface CollectionOptions {
  pool: pg.Pool;
  /** Resolves collectors by binding adapter version. Production passes productionCollectorRegistry(). */
  registry: CollectorRegistry;
  paidCollectionEnabled: boolean;
  /** The scoped system principal recorded for scheduled work. */
  workerId: string;
  /** Opens an account's saved login for one admitted call. A runtime that needs one refuses without it. */
  openSession?: (target: { scopeId: string; accountId: string; generation: number }) => Promise<CollectorSession>;
  policy?: PollingPolicy;
  clock?: () => Date;
  /** The outbound call deadline; the dispatch lease is longer, so a live call never outlives its lease. */
  callTimeoutMs?: number;
  /** Outbound attempts allowed for one operation, retries included. */
  maxAttempts?: number;
  /** Lease time beyond the call deadline before a silent attempt is treated as abandoned. */
  leaseMarginMs?: number;
}

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const LEASE_MARGIN_MS = 60_000;

type Fail = (reason: string, extra?: { holdUntil?: Date | null; reauthorize?: boolean; clearCapture?: boolean; onlyIfRunning?: boolean }) => Promise<void>;

interface CapturedBase {
  reservationId: string;
  observedAt: string;
  collectedAt: string;
  reportedUnits: string | null;
}

interface CapturedPostMetrics extends CapturedBase {
  purpose: "POST_METRICS";
  requestedFields: string[];
  windowExpiredFields: string[];
  posts: Array<{ externalPostId: string; observationKey: string; metrics: MetricDraft[] } | { externalPostId: string; error: "NOT_FOUND" | "FETCH_ERROR" }>;
}

interface CapturedAccountMetrics extends CapturedBase {
  purpose: "ACCOUNT_METRICS";
  requestedFields: string[];
  observationKey: string;
  metrics: MetricDraft[];
}

interface CapturedDiscovery extends CapturedBase {
  purpose: "DISCOVERY";
  pass: number;
  pageCursor: string | null;
  nextCursor: string | null;
  excluded: number;
  /** The pass ended at its page limit although the provider had more. */
  truncated?: boolean;
  posts: Array<{ externalPostId: string; publishedAt: string; observationKey: string; metrics: MetricDraft[] }>;
}

type Captured = CapturedPostMetrics | CapturedAccountMetrics | CapturedDiscovery;

const PURPOSE_FOR_KIND: Array<[JobKind, CollectionPurpose]> = [
  ["DISCOVER_POSTS", "DISCOVERY"],
  ["COLLECT_POST_METRICS", "POST_METRICS"],
  ["COLLECT_ACCOUNT_METRICS", "ACCOUNT_METRICS"],
];

/** Durable worker handlers for the three collection job kinds. */
export function collectionHandlers(options: CollectionOptions): Partial<Record<JobKind, JobHandler>> {
  const handlers: Partial<Record<JobKind, JobHandler>> = {};
  for (const [kind, purpose] of PURPOSE_FOR_KIND) handlers[kind] = (command, context) => runCollection(options, command, purpose, context);
  return handlers;
}

function sameFields(left: { request: string[]; windowExpired: string[] }, right: { request: string[]; windowExpired: string[] }): boolean {
  return left.request.join(",") === right.request.join(",") && left.windowExpired.join(",") === right.windowExpired.join(",");
}

/** Ingestion time never precedes the provider's observation time, even with a little clock skew. */
function ingestedAt(local: Date, observedAt: Date): string {
  return new Date(Math.max(local.getTime(), observedAt.getTime())).toISOString();
}

function ignoreConflict(error: unknown): void {
  if (!(error instanceof ContractError && error.code === "CONFLICT")) throw error;
}

async function runCollection(options: CollectionOptions, command: JobCommand, purpose: CollectionPurpose, job: JobContext): Promise<void> {
  const clock = options.clock ?? (() => new Date());
  const policy = options.policy ?? DEFAULT_POLLING_POLICY;
  if (!command.accountId || !command.generation) throw new PermanentJobError();
  const target: CollectionTarget = {
    scopeId: command.scopeId,
    accountId: command.accountId,
    generation: command.generation,
    ...(command.actorUserId ? { actorUserId: command.actorUserId } : {}),
  };
  const run = await openCollectionRun(options.pool, { ...target, operationId: command.operationId, purpose, trigger: command.actorUserId ? "REFRESH" : "SCHEDULED", now: clock() });
  if (run.state === "SUCCEEDED") return;
  const fail: Fail = (reason, extra = {}) =>
    failCollectionRun(options.pool, { scopeId: target.scopeId, accountId: target.accountId, runId: run.runId, reason, now: clock(), generation: target.generation, ...extra });
  try {
    await collect(options, { target, purpose, run, command, policy, clock, job, fail });
  } catch (error) {
    // A final failure never leaves the run RUNNING: status must show it failed. Specific reasons recorded
    // earlier are kept; this only closes runs that are still open.
    const final = error instanceof ContractError || error instanceof SchemaError || error instanceof PermanentJobError || job.retryCount >= job.retryLimit;
    if (final) await fail(error instanceof ContractError ? error.code : error instanceof Error ? error.name.slice(0, 64) : "FAILED", { onlyIfRunning: true }).catch(() => undefined);
    throw error;
  }
}

async function collect(
  options: CollectionOptions,
  input: { target: CollectionTarget; purpose: CollectionPurpose; run: { runId: string; captured: unknown }; command: JobCommand; policy: PollingPolicy; clock: () => Date; job: JobContext; fail: Fail },
): Promise<void> {
  const { target, purpose, run, command, policy, clock, job, fail } = input;
  let loaded: LoadedTarget;
  let runtime: CollectorRuntime;
  try {
    loaded = await loadCollectionTarget(options.pool, target);
    // Never substitutes another collector: an unavailable one fails the run.
    runtime = runtimeFor(options.registry, loaded.adapterVersion, purpose);
  } catch (error) {
    await fail(error instanceof ContractError ? error.code : "UNAVAILABLE");
    throw error;
  }

  let captured = run.captured as Captured | null;
  if (captured) {
    // A response was captured before a crash: settle its reservation and persist it without calling again.
    await reconcileReservation(options.pool, {
      reservationId: captured.reservationId,
      outcome: "SUCCEEDED",
      observedUsage: captured.reportedUnits === null ? null : BigInt(captured.reportedUnits),
      evidenceSource: captured.reportedUnits === null ? "ESTIMATE" : "PROVIDER",
      now: clock(),
    }).catch(ignoreConflict);
  } else {
    captured = await callProvider(options, { target, loaded, runtime, purpose, runId: run.runId, operationId: command.operationId, policy, clock, job, fail });
    if (!captured) return;
  }
  await persist(options, { target, loaded, runtime, runId: run.runId, captured, clock, policy, fail });
}

async function callProvider(
  options: CollectionOptions,
  input: {
    target: CollectionTarget;
    loaded: LoadedTarget;
    runtime: CollectorRuntime;
    purpose: CollectionPurpose;
    runId: string;
    operationId: string;
    policy: PollingPolicy;
    clock: () => Date;
    job: JobContext;
    fail: Fail;
  },
): Promise<Captured | null> {
  const { target, loaded, runtime, purpose, clock, fail } = input;
  const now = clock();

  // Plan the one outbound call this attempt makes.
  let resources = 1;
  let postPlan: { externalPostIds: string[]; request: string[]; windowExpired: string[] } | null = null;
  let discoveryPlan: { pass: number; cursor: string | null; lastPage: boolean } | null = null;
  if (purpose === "POST_METRICS") {
    const candidates = await listPollCandidates(options.pool, { scopeId: target.scopeId, accountId: target.accountId, now, maxPostAgeMs: input.policy.maxPostAgeMs });
    const due = duePosts(input.policy, { now, posts: candidates, limit: candidates.length });
    if (due.length === 0) {
      await finishIdleRun(options.pool, { scopeId: target.scopeId, runId: input.runId, now, reason: "NOTHING_DUE" });
      return null;
    }
    // Field sets differ by post age (private fields expire). Serve the most overdue post's group, most overdue
    // first inside it, bounded by the batch size, so no age band starves another.
    const dueSince = (post: (typeof due)[number]) => post.lastObservedAt
      ? post.lastObservedAt.getTime() + (postCadenceMs(input.policy, { publishedAt: post.publishedAt, now }) ?? 0)
      : post.publishedAt!.getTime();
    const overdue = [...due].sort((left, right) => dueSince(left) - dueSince(right) || left.id.localeCompare(right.id));
    const fields = postFieldsForAge(runtime.definition, { publishedAt: overdue[0]!.publishedAt, now });
    const batch = overdue
      .filter((post) => sameFields(postFieldsForAge(runtime.definition, { publishedAt: post.publishedAt, now }), fields))
      .slice(0, Math.min(input.policy.maxPostsPerRun, runtime.definition.limits.batchSize));
    postPlan = { externalPostIds: batch.map((post) => post.externalPostId), request: fields.request, windowExpired: fields.windowExpired };
    resources = batch.length;
  } else if (purpose === "DISCOVERY") {
    let checkpoint = loaded.checkpoint;
    if (checkpoint?.complete && target.actorUserId && runtime.definition.postMetrics.withDiscovery) {
      // A person asked for new counts, and here they come with the list: read it again from the top.
      const { pass } = await resetDiscoveryCheckpoint(options.pool, { workerId: options.workerId, scopeId: target.scopeId, accountId: target.accountId, bindingId: loaded.bindingId, generation: target.generation });
      checkpoint = { pass };
    }
    if (checkpoint?.complete) {
      // The scheduler starts the next pass; a job for a finished pass has nothing to do.
      await finishIdleRun(options.pool, { scopeId: target.scopeId, runId: input.runId, now, reason: "PASS_COMPLETE" });
      return null;
    }
    discoveryPlan = { pass: checkpoint?.pass ?? 0, cursor: checkpoint?.nextCursor ?? null, lastPage: (checkpoint?.pages ?? 0) + 1 >= (runtime.definition.discovery?.maxPagesPerPass ?? Number.POSITIVE_INFINITY) };
    resources = runtime.definition.discovery?.pageSize ?? 1;
  }

  // Attempts of one operation are numbered. An earlier attempt left pending by a dead delivery is settled
  // first: unsent is released; sent and past its lease stays reserved as UNCERTAIN; sent and still leased
  // may still be running, so this delivery backs off instead of overlapping it.
  const prior = await options.pool.query<{ id: string; attempt: number; state: string; dispatched_at: Date | null; lease_until: Date }>(
    `SELECT id, attempt, state, dispatched_at, lease_until FROM budget_reservations
     WHERE allowance_type = 'provider' AND scope_id = $1 AND operation_id = $2 ORDER BY attempt DESC LIMIT 1`,
    [target.scopeId, input.operationId],
  );
  const last = prior.rows[0];
  if (last?.state === "PENDING") {
    if (last.dispatched_at && last.lease_until.getTime() > now.getTime()) throw new TransientJobError();
    await reconcileReservation(options.pool, { reservationId: last.id, outcome: last.dispatched_at ? "UNCERTAIN" : "FAILED", evidenceSource: "ESTIMATE", detail: "WORKER_RESTART", now })
      .catch(ignoreConflict);
  }
  const attempt = (last?.attempt ?? 0) + 1;
  if (attempt > (options.maxAttempts ?? 4)) {
    await fail("ATTEMPTS_EXHAUSTED");
    throw new PermanentJobError();
  }

  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const leaseMs = callTimeoutMs + (options.leaseMarginMs ?? LEASE_MARGIN_MS);
  let reservationId: string;
  try {
    const admission = await admitProviderAttempt(options.pool, {
      ...(target.actorUserId ? { actorUserId: target.actorUserId } : { workerId: options.workerId }),
      scopeId: target.scopeId,
      accountId: target.accountId,
      generation: target.generation,
      provider: runtime.definition.platform,
      purpose,
      operationId: input.operationId,
      attempt,
      estimate: { units: runtime.estimateUnits(purpose, resources), pricingVersion: runtime.pricingVersion, capabilityVersion: runtime.definition.capabilityVersion },
      paidCollectionEnabled: options.paidCollectionEnabled,
      ...(runtime.spending ? { spending: runtime.spending } : {}),
      now,
      leaseMs,
    });
    reservationId = admission.reservationId;
  } catch (error) {
    // Another attempt for this account is in flight (another worker or purpose): try again shortly.
    if (error instanceof AccountBusyError) {
      await fail("ACCOUNT_BUSY");
      throw new TransientJobError();
    }
    // Exhausted or expired allowance, rate-limit hold or cooldown: no call, no fallback.
    await fail(error instanceof UncertainUsageError ? "USAGE_UNCERTAIN" : error instanceof ContractError ? error.code : "ADMISSION_FAILED");
    throw error;
  }

  let session: CollectorSession | undefined;
  try {
    // Only an admitted call opens (and if needed refreshes) the login; it goes to the runtime and nowhere else.
    if (runtime.needsSession) {
      if (!options.openSession) throw new ContractError("CAPABILITY_UNAVAILABLE");
      session = await options.openSession({ scopeId: target.scopeId, accountId: target.accountId, generation: target.generation });
    }
    await markReservationDispatched(options.pool, {
      reservationId, runId: input.runId, endpointFamily: purpose.toLowerCase(), generation: target.generation,
      paidCollectionEnabled: options.paidCollectionEnabled, leaseMs, ...(runtime.spending ? { spending: runtime.spending } : {}),
      ...(target.actorUserId ? { actorUserId: target.actorUserId } : {}), now: clock(),
    });
  } catch (error) {
    // Nothing left: release the unsent reservation.
    await reconcileReservation(options.pool, { reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", detail: "NOT_DISPATCHED", now: clock() }).catch(ignoreConflict);
    // A login that cannot be opened or renewed any more (a renewal whose result was lost, an unreadable secret) needs a
    // person. Without this the account would look connected and offer no way to connect again.
    await fail(error instanceof ContractError ? error.code : "DISPATCH_REFUSED", { reauthorize: runtime.needsSession === true && error instanceof ContractError && error.code === "REAUTH_REQUIRED" });
    throw error;
  }

  const controller = new AbortController();
  const onJobAbort = () => controller.abort();
  input.job.signal.addEventListener("abort", onJobAbort, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error("provider call timed out")); }, callTimeoutMs);
    timer.unref();
  });
  const callContext = { scopeId: target.scopeId, accountId: target.accountId, bindingId: loaded.bindingId, signal: controller.signal, ...(session ? { session } : {}) };
  let meta: ProviderResponseMeta | undefined;
  let captured: Captured;
  try {
    if (purpose === "POST_METRICS") {
      const plan = postPlan!;
      const response = await Promise.race([runtime.fetchPostMetrics(callContext, { externalPostIds: plan.externalPostIds, fields: plan.request }), deadline]);
      meta = response.meta;
      captured = {
        purpose, reservationId, observedAt: response.observedAt.toISOString(), collectedAt: ingestedAt(clock(), response.observedAt), reportedUnits: response.reportedUnits?.toString() ?? null,
        requestedFields: plan.request, windowExpiredFields: plan.windowExpired,
        // Only results for posts that were asked for are kept.
        posts: response.posts.filter((post) => plan.externalPostIds.includes(post.externalPostId)),
      };
    } else if (purpose === "ACCOUNT_METRICS") {
      const response = await Promise.race([runtime.fetchAccountMetrics(callContext), deadline]);
      meta = response.meta;
      captured = {
        purpose, reservationId, observedAt: response.observedAt.toISOString(), collectedAt: ingestedAt(clock(), response.observedAt), reportedUnits: response.reportedUnits?.toString() ?? null,
        requestedFields: runtime.definition.accountMetrics.fields, observationKey: response.observationKey, metrics: response.metrics,
      };
    } else {
      const plan = discoveryPlan!;
      const response = await Promise.race([runtime.discoverPage(callContext, plan.cursor), deadline]);
      meta = response.meta;
      const eligible = response.posts.filter((post) => post.kind === "post" && post.publishedAt !== null);
      captured = {
        purpose, reservationId, observedAt: response.observedAt.toISOString(), collectedAt: ingestedAt(clock(), response.observedAt), reportedUnits: response.reportedUnits?.toString() ?? null,
        pass: plan.pass, pageCursor: plan.cursor, nextCursor: plan.lastPage ? null : response.nextCursor, excluded: response.posts.length - eligible.length, truncated: plan.lastPage && response.nextCursor !== null,
        posts: eligible.map((post) => ({ externalPostId: post.externalPostId, publishedAt: post.publishedAt!.toISOString(), observationKey: post.observationKey, metrics: post.metrics })),
      };
    }
  } catch (error) {
    const classified = error instanceof ProviderCallError || error instanceof ProviderNotSentError || error instanceof ProviderAnswerError;
    if (error instanceof ContractError && !controller.signal.aborted) {
      // The runtime refused the call itself. The attempt was already marked dispatched, so a refusal known only
      // locally stays UNCERTAIN (conservative) unless it never left; a source that is off refuses earlier, at runtimeFor.
      await reconcileReservation(options.pool, { reservationId, outcome: "FAILED", evidenceSource: "ESTIMATE", detail: error.code, now: clock() }).catch(ignoreConflict);
      await fail(error.code);
      throw error;
    }
    // Anything unclassified after dispatch (timeout, abort, a broken connection) has an unknown outcome and stays reserved.
    const settled = await record(() => settleProviderFailure(options.pool, { reservationId, error, now: clock() }));
    if (settled.meta) await noteProviderResponse(options.pool, { reservationId, meta: settled.meta, now: clock() }).catch(() => undefined);
    await record(() => fail(settled.reason, { holdUntil: settled.holdMs > 0 ? new Date(clock().getTime() + settled.holdMs) : null, reauthorize: settled.reauthorize }));
    // Under a rule that stops on lost calls, an uncertain one is not repeated: the operator counts it first.
    if (classified && !settled.transient) throw new PermanentJobError();
    if (settled.outcome === "UNCERTAIN" && runtime.spending?.stopOnUncertain) throw new PermanentJobError();
    throw new TransientJobError();
  } finally {
    clearTimeout(timer);
    input.job.signal.removeEventListener("abort", onJobAbort);
  }
  const settle = () => reconcileReservation(options.pool, {
    reservationId,
    outcome: "SUCCEEDED",
    observedUsage: captured.reportedUnits === null ? null : BigInt(captured.reportedUnits),
    evidenceSource: captured.reportedUnits === null ? "ESTIMATE" : "PROVIDER",
    now: clock(),
  });
  try {
    // Capture before settling or persisting: a later database failure must not repeat the provider call.
    await record(() => captureCollectionResponse(options.pool, { scopeId: target.scopeId, runId: input.runId, captured }));
  } catch (error) {
    // The run was finished elsewhere (a later delivery took over). The call itself succeeded, so its usage
    // is confirmed; this response is discarded rather than written twice.
    await settle().catch(ignoreConflict);
    throw error;
  }
  // A replay after a lost acknowledgement finds it settled already.
  await record(settle).catch(ignoreConflict);
  if (meta) await noteProviderResponse(options.pool, { reservationId, meta, now: clock() }).catch(() => undefined);
  return captured;
}

async function persist(
  options: CollectionOptions,
  input: { target: CollectionTarget; loaded: LoadedTarget; runtime: CollectorRuntime; runId: string; captured: Captured; clock: () => Date; policy: PollingPolicy; fail: Fail },
): Promise<void> {
  const { target, captured } = input;
  try {
    if (captured.purpose === "POST_METRICS") {
      await commitPostMetrics(options.pool, {
        ...target,
        runId: input.runId,
        commit: {
          observedAt: new Date(captured.observedAt),
          collectedAt: new Date(captured.collectedAt),
          sourceVersion: input.runtime.adapterVersion,
          requestedFields: captured.requestedFields,
          windowExpiredFields: captured.windowExpiredFields,
          posts: captured.posts,
        },
      });
    } else if (captured.purpose === "ACCOUNT_METRICS") {
      await commitAccountMetrics(options.pool, {
        ...target,
        runId: input.runId,
        observedAt: new Date(captured.observedAt),
        collectedAt: new Date(captured.collectedAt),
        sourceVersion: input.runtime.adapterVersion,
        observationKey: captured.observationKey,
        metrics: captured.metrics,
        requestedFields: captured.requestedFields,
      });
    } else {
      const observedAt = new Date(captured.observedAt);
      const collectedAt = new Date(captured.collectedAt);
      let page: { postIds: string[]; skippedBeforeCutoff: number; skippedInactive: number } | null = null;
      try {
        page = await commitDiscoveryPage(options.pool, {
          workerId: options.workerId,
          ...(target.actorUserId ? { requesterUserId: target.actorUserId } : {}),
          scopeId: target.scopeId,
          accountId: target.accountId,
          bindingId: input.loaded.bindingId,
          generation: target.generation,
          sourceVersion: input.runtime.adapterVersion,
          pageCursor: captured.pageCursor,
          nextCursor: captured.nextCursor,
          posts: captured.posts.map((post) => ({ externalPostId: post.externalPostId, publishedAt: new Date(post.publishedAt), observedAt, collectedAt, observationKey: post.observationKey, metrics: post.metrics })),
        });
      } catch (error) {
        // A crash after the page committed but before the run finished: the checkpoint already shows this page.
        const current = await loadCollectionTarget(options.pool, target);
        const committed = current.checkpoint?.pass === captured.pass && (current.checkpoint.pageCursor ?? null) === captured.pageCursor && (current.checkpoint.nextCursor ?? null) === captured.nextCursor;
        if (!(error instanceof ContractError && error.code === "CONFLICT" && committed)) throw error;
      }
      const finishedAt = input.clock();
      await finishDiscoveryRun(options.pool, {
        scopeId: target.scopeId,
        accountId: target.accountId,
        runId: input.runId,
        now: finishedAt,
        nextRunAt: captured.nextCursor === null ? new Date(finishedAt.getTime() + input.policy.discoveryEveryMs) : finishedAt,
        counts: { posts: page?.postIds.length ?? null, skippedBeforeCutoff: page?.skippedBeforeCutoff ?? null, skippedInactive: page?.skippedInactive ?? null, excluded: captured.excluded, truncated: captured.truncated ?? false, complete: captured.nextCursor === null },
      });
    }
  } catch (error) {
    if (error instanceof ContractError) {
      // Stale authority, a disconnect or a conflicting replay: nothing is committed. Usage already confirmed
      // for the call stays confirmed; cancellation is not a refund.
      await input.fail(error.code, { clearCapture: true });
    } else if (error instanceof SchemaError) {
      // The provider response cannot be stored truthfully (bad time or value): record it and stop, no retry.
      await input.fail("INVALID_RESPONSE", { clearCapture: true });
      throw new PermanentJobError();
    }
    throw error;
  }
}
