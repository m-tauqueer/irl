import { Controller, Get, Param, Post, Query, Req } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { audienceChange, listScopeReports, liveReportTransport, loadPostAnalytics, overviewTotals, readAnalysisReport, refusingReportTransport, requestPostReport } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, uuid, type ApiRequest } from "./http-contract.js";

function instant(value: unknown, fallback: Date): Date {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) throw new ContractError("VALIDATION_ERROR");
  return new Date(value);
}

@Controller()
export class AnalyticsController {
  constructor(private readonly database: ApiDatabase) {}

  @Get("scopes/:scopeId/posts/:postId/analytics")
  async post(@Param("scopeId") id: string, @Param("postId") postId: string, @Query("asOf") asOf: string | undefined, @Query("knowledgeCutoffAt") cutoff: string | undefined, @Req() request: ApiRequest) {
    const now = new Date();
    const pool = this.database.getPool();
    return loadPostAnalytics(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), postId: uuid(postId), asOf: instant(asOf, now), knowledgeCutoffAt: instant(cutoff, now) });
  }

  @Get("scopes/:scopeId/overview")
  async overview(@Param("scopeId") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() request: ApiRequest) {
    const end = instant(to, new Date());
    const start = instant(from, new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000));
    const pool = this.database.getPool();
    return overviewTotals(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), from: start, to: end });
  }

  @Get("scopes/:scopeId/audience")
  async audience(@Param("scopeId") id: string, @Query("accountId") accountId: string | undefined, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() request: ApiRequest) {
    if (!accountId) throw new ContractError("VALIDATION_ERROR");
    const end = instant(to, new Date());
    const start = instant(from, new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000));
    const pool = this.database.getPool();
    return audienceChange(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), accountId: uuid(accountId), from: start, to: end });
  }

  @Get("scopes/:scopeId/reports")
  async reports(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const config = loadOperatorConfig();
    return { enabled: config.aiEnabled, reports: await listScopeReports(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) }) };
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
      asOf: instant(request.body?.asOf, now),
      knowledgeCutoffAt: instant(request.body?.knowledgeCutoffAt, now),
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
