import { Controller, Get, Param, Post, Query, Req, Res } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { audienceChange, exportScopeFacts, listPostFacts, listPostObservations, parseAnalyticsInstant, listScopeReports, liveReportTransport, loadPostAnalytics, loadPostCohort, parsePostMetric, readAnalysisReport, refusingReportTransport, requestPostReport, scopeOverview } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, uuid, type ApiRequest } from "./http-contract.js";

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

@Controller()
export class AnalyticsController {
  constructor(private readonly database: ApiDatabase) {}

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
  async overview(@Param("scopeId") id: string, @Query("from") from: unknown, @Query("to") to: unknown, @Query("accountId") accountId: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    // The session is checked before any parameter, so an unauthenticated request is 401, not 400.
    const actorUserId = await authenticatedUser(pool, request);
    const now = new Date();
    const end = instant(to, now, now);
    const start = instant(from, new Date(end.getTime() - WEEK_MS), now);
    return scopeOverview(pool, { actorUserId, scopeId: uuid(id), from: start, to: end, knowledgeCutoffAt: instant(cutoff, now, now), accountId: optionalUuid(accountId) });
  }

  @Get("scopes/:scopeId/analytics/posts")
  async posts(@Param("scopeId") id: string, @Query("from") from: unknown, @Query("to") to: unknown, @Query("accountId") accountId: unknown, @Query("knowledgeCutoffAt") cutoff: unknown, @Query("limit") limit: unknown, @Query("cursor") cursor: unknown, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    // The session is checked before any parameter, so an unauthenticated request is 401, not 400.
    const actorUserId = await authenticatedUser(pool, request);
    const now = new Date();
    const end = instant(to, now, now);
    const start = instant(from, new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000), now);
    const page = pageLimit(limit);
    const after = cursorParam(cursor);
    return listPostFacts(pool, {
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

  /** The scope's post and report records as a file. The body and the file name both carry the scope id. */
  @Get("scopes/:scopeId/export")
  async export(@Param("scopeId") id: string, @Req() request: ApiRequest, @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void }) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    const scopeId = uuid(id);
    const facts = await exportScopeFacts(pool, { actorUserId, scopeId });
    const exportedAt = new Date().toISOString();
    response.setHeader("content-disposition", `attachment; filename="irl-export-${scopeId}-${exportedAt.slice(0, 10)}.json"`);
    return { format: "irl-scope-export-v1", scopeId, exportedAt, ...facts };
  }

  @Get("scopes/:scopeId/reports")
  async reports(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return { enabled: false, reason: "AI_BUDGET_CONTROLS_PENDING", reports: await listScopeReports(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) }) };
  }

  @Post("scopes/:scopeId/reports")
  async createReport(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const config = loadOperatorConfig();
    const pool = this.database.getPool();
    const now = new Date();
    return requestPostReport(pool, {
      actorUserId: await authenticatedUser(pool, request, true),
      scopeId: uuid(id),
      postId: uuid(request.body?.postId),
      asOf: instant(request.body?.asOf, now, now),
      knowledgeCutoffAt: instant(request.body?.knowledgeCutoffAt, now, now),
      aiEnabled: config.aiEnabled,
      provider: config.aiProvider,
      model: config.aiModel,
      apiKey: config.aiApiKey,
      transport: config.aiEnabled && config.aiApiKey ? liveReportTransport() : refusingReportTransport(),
    });
  }

  @Get("scopes/:scopeId/reports/:reportId")
  async report(@Param("scopeId") id: string, @Param("reportId") reportId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return readAnalysisReport(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), reportId: uuid(reportId) });
  }
}
