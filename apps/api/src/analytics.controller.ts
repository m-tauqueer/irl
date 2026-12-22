import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ContractError } from "@ca/contracts";
import { audienceChange, exportCsv, exportScope, listPostFacts, listPostObservations, parseAnalyticsInstant, listScopeReports, loadPostAnalytics, loadPostCohort, parsePostMetric, parsePostSort, parseReportSubject, readScopeReport, reportChoices, scopeOverview, type CsvFile, type GrowthChoice } from "@ca/identity";
import type { ReportRuntime } from "@ca/domain";
import { requestReport } from "@ca/queue";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";
import { REPORT_RUNTIME } from "./report-runtime.js";

/** Clock skew allowed for a client-supplied instant; a knowledge boundary in the future cannot be replayed. */
const FUTURE_SKEW_MS = 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function instant(value: unknown, fallback: Date, now = new Date()): Date {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length > 40) throw new ContractError("VALIDATION_ERROR");
  const parsed = parseAnalyticsInstant(value);
  if (parsed.getTime() > now.getTime() + FUTURE_SKEW_MS) throw new ContractError("VALIDATION_ERROR");
  return parsed;
}

export function pageLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9]\d{0,2}$/.test(value)) throw new ContractError("VALIDATION_ERROR");
  return Number(value);
}

function cursorParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 512) throw new ContractError("VALIDATION_ERROR");
  return value;
}

function optionalUuid(value: unknown): string | null {
  return value === undefined ? null : uuid(value);
}

const PLATFORM = /^[a-z]{1,20}$/;
function platformParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !PLATFORM.test(value)) throw new ContractError("VALIDATION_ERROR");
  return value;
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  const found = allowed.find((item) => item === value);
  if (!found) throw new ContractError("VALIDATION_ERROR");
  return found;
}

function searchParam(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.includes("\u0000")) throw new ContractError("VALIDATION_ERROR");
  return value;
}

@Controller()
export class AnalyticsController {
  constructor(private readonly database: ApiDatabase, @Inject(REPORT_RUNTIME) private readonly reportRuntime: ReportRuntime) {}

  @Get("scopes/:scopeId/posts/:postId/analytics")
  async post(@Param("scopeId") id: string, @Param("postId") postId: string, @Query("asOf") asOf: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Req() request: ApiRequest) {
    const now = new Date();
    const pool = this.database.getPool();
    return loadPostAnalytics(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), postId: uuid(postId), asOf: instant(asOf, now, now), knowledgeCutoffAt: instant(cutoff, now, now) });
  }

  @Get("scopes/:scopeId/posts/:postId/observations")
  async observations(@Param("scopeId") id: string, @Param("postId") postId: string, @Query("asOf") asOf: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Req() request: ApiRequest) {
    const now = new Date();
    const pool = this.database.getPool();
    return listPostObservations(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), postId: uuid(postId), asOf: instant(asOf, now, now), knowledgeCutoffAt: instant(cutoff, now, now) });
  }

  @Get("scopes/:scopeId/posts/:postId/cohort")
  async cohort(@Param("scopeId") id: string, @Param("postId") postId: string, @Query("metric") metric: unknown, @Query("asOf") asOf: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Req() request: ApiRequest) {
    const now = new Date();
    const pool = this.database.getPool();
    return loadPostCohort(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), postId: uuid(postId), metric: metric === undefined ? "likes" : parsePostMetric(metric), asOf: instant(asOf, now, now), knowledgeCutoffAt: instant(cutoff, now, now) });
  }

  @Get("scopes/:scopeId/overview")
  async overview(@Param("scopeId") id: string, @Query("from") from: unknown, @Query("to") to: unknown, @Query("accountId") accountId: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Query("chartPlatform") chartPlatform: unknown, @Query("chartMetric") chartMetric: unknown, @Query("chartBasis") chartBasis: unknown, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    // The session is checked before any parameter, so an unauthenticated request is 401, not 400.
    const actorUserId = await authenticatedUser(pool, request);
    const now = new Date();
    const end = instant(to, now, now);
    const start = instant(from, new Date(end.getTime() - WEEK_MS), now);
    const platform = platformParam(chartPlatform), basis = oneOf(chartBasis, ["window", "sinceFirst"]);
    const chart: Partial<GrowthChoice> = { ...(platform ? { platform } : {}), ...(chartMetric === undefined ? {} : { metric: parsePostMetric(chartMetric) }), ...(basis ? { basis } : {}) };
    return scopeOverview(pool, { chart, actorUserId, scopeId: uuid(id), from: start, to: end, knowledgeCutoffAt: instant(cutoff, now, now), accountId: optionalUuid(accountId) });
  }

  @Get("scopes/:scopeId/analytics/posts")
  async posts(@Param("scopeId") id: string, @Query("from") from: unknown, @Query("to") to: unknown, @Query("accountId") accountId: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Query("limit") limit: unknown, @Query("cursor") cursor: unknown,
    @Query("sort") sort: unknown, @Query("order") order: unknown, @Query("platform") platform: unknown, @Query("q") q: unknown, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    // The session is checked before any parameter, so an unauthenticated request is 401, not 400.
    const actorUserId = await authenticatedUser(pool, request);
    const now = new Date();
    const end = instant(to, now, now);
    const start = instant(from, new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000), now);
    const page = pageLimit(limit);
    const after = cursorParam(cursor);
    return listPostFacts(pool, {
      sort: sort === undefined ? "published" : parsePostSort(sort), order: oneOf(order, ["desc", "asc"]) ?? "desc", platform: platformParam(platform) ?? null, search: searchParam(q),
      actorUserId, scopeId: uuid(id), from: start, to: end, knowledgeCutoffAt: instant(cutoff, now, now), accountId: optionalUuid(accountId),
      ...(page === undefined ? {} : { limit: page }), ...(after === undefined ? {} : { cursor: after }),
    });
  }

  @Get("scopes/:scopeId/audience")
  async audience(@Param("scopeId") id: string, @Query("accountId") accountId: unknown, @Query("from") from: unknown, @Query("to") to: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Query("limit") limit: unknown, @Query("cursor") cursor: unknown, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    // The session is checked before any parameter, so an unauthenticated request is 401, not 400.
    const actorUserId = await authenticatedUser(pool, request);
    const now = new Date();
    const end = instant(to, now, now);
    const start = instant(from, new Date(end.getTime() - WEEK_MS), now);
    const page = pageLimit(limit);
    const after = cursorParam(cursor);
    return audienceChange(pool, {
      actorUserId, scopeId: uuid(id), accountId: uuid(accountId), from: start, to: end, knowledgeCutoffAt: instant(cutoff, now, now),
      ...(page === undefined ? {} : { limit: page }), ...(after === undefined ? {} : { cursor: after }),
    });
  }

  /** Everything stored for the scope, as one JSON file, except secrets. The body and the file name carry the scope id. */
  @Get("scopes/:scopeId/export")
  async export(@Param("scopeId") id: string, @Req() request: ApiRequest, @Res() response: ServerResponse): Promise<void> {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    const scopeId = uuid(id);
    const now = new Date();
    const parts = exportScope(pool, { actorUserId, scopeId, now });
    // The first part checks access, so a refusal is still an ordinary error answer.
    const first = await parts.next();
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("content-disposition", `attachment; filename="irl-export-${scopeId}-${now.toISOString().slice(0, 10)}.json"`);
    // A failure later on cuts the connection, so a partial file never looks like a finished download.
    await pipeline(Readable.from((async function* () { yield first.value; yield* parts; })()), response).catch(() => undefined);
  }

  /** Posts with their latest exact counts, or every stored reading, as a CSV file a spreadsheet can open. */
  @Get("scopes/:scopeId/export/posts.csv")
  async postsCsv(@Param("scopeId") id: string, @Query("accountId") accountId: unknown, @Req() request: ApiRequest, @Res() response: ServerResponse): Promise<void> {
    return this.csv("posts", id, accountId, request, response);
  }

  @Get("scopes/:scopeId/export/readings.csv")
  async readingsCsv(@Param("scopeId") id: string, @Query("accountId") accountId: unknown, @Req() request: ApiRequest, @Res() response: ServerResponse): Promise<void> {
    return this.csv("readings", id, accountId, request, response);
  }

  private async csv(file: CsvFile, id: string, accountId: unknown, request: ApiRequest, response: ServerResponse): Promise<void> {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    const scopeId = uuid(id);
    const now = new Date();
    const parts = exportCsv(pool, { actorUserId, scopeId, file, accountId: optionalUuid(accountId), now });
    // The first part checks access, so a refusal is still an ordinary error answer.
    const first = await parts.next();
    response.setHeader("content-type", "text/csv; charset=utf-8");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("content-disposition", `attachment; filename="irl-${file}-${scopeId}-${now.toISOString().slice(0, 10)}.csv"`);
    await pipeline(Readable.from((async function* () { yield first.value; yield* parts; })()), response).catch(() => undefined);
  }

  /** Accounts and posts a report can be asked for, and why each other one cannot. */
  @Get("scopes/:scopeId/report-choices")
  async reportChoices(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return reportChoices(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) });
  }

  /** Stored reports, requests in progress or failed, and whether a new one can be asked for now, with the reason. */
  @Get("scopes/:scopeId/reports")
  async reports(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return listScopeReports(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), runtime: this.reportRuntime });
  }

  /** A post report (`postId`) or an account-period report (`accountId`, `from`, `to` as UTC days). */
  @Post("scopes/:scopeId/reports")
  async createReport(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const { postId, accountId, from, to, requestIdentity } = request.body ?? {};
    const subject = parseReportSubject({ ...(postId === undefined ? {} : { postId: uuid(postId) }), ...(accountId === undefined ? {} : { accountId: uuid(accountId) }), from, to });
    return requestReport(pool, async () => (await this.database.getQueue()).boss, { actorUserId, scopeId: uuid(id), subject, requestIdentity: textField(requestIdentity, 96), runtime: this.reportRuntime });
  }

  @Get("scopes/:scopeId/reports/:reportId")
  async report(@Param("scopeId") id: string, @Param("reportId") reportId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return readScopeReport(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), reportId: uuid(reportId) });
  }
}
