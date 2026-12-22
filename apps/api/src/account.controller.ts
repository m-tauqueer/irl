import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { collectionStatus, outboundHold, providerAllowanceState, providerUsageSummary, addManualObservation, authorize, beginOAuthAttempt, createManualPost, createManualStub, credentialKeyring, disconnectVerifiedAccount, listAccountHealth, listScopePosts, parseImportCount, postSeries, saveXLogin, xAuthorizationUrl } from "@ca/identity";
import { missingCapabilities, supportsPurpose, type CollectorRegistry } from "@ca/domain";
import { requestAccountRefresh } from "@ca/queue";
import { COLLECTOR_REGISTRY } from "./collector-registry.js";
import { ApiDatabase } from "./database.service.js";
import { authenticatedSession, authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return textField(value, max);
}

@Controller()
export class AccountController {
  constructor(private readonly database: ApiDatabase, @Inject(COLLECTOR_REGISTRY) private readonly registry: CollectorRegistry) {}

  @Get("scopes/:scopeId/accounts")
  async list(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    return listAccountHealth(pool, { actorUserId, scopeId: uuid(id) });
  }

  @Post("scopes/:scopeId/accounts")
  async createManual(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    return createManualStub(pool, {
      actorUserId,
      scopeId: uuid(id),
      platform: textField(request.body?.platform, 32),
      displayHandle: optionalText(request.body?.displayHandle, 80),
      displayName: optionalText(request.body?.displayName, 120),
    });
  }

  @Post("scopes/:scopeId/accounts/:accountId/disconnect")
  async disconnect(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    await disconnectVerifiedAccount(pool, { actorUserId, scopeId: uuid(id), accountId: uuid(accountId) });
    return { ok: true };
  }

  @Get("scopes/:scopeId/oauth/x/start")
  async xStart(@Param("scopeId") id: string, @Query("accountId") accountId: string | undefined, @Req() request: ApiRequest, @Res() response: { redirect: (url: string) => void }): Promise<void> {
    const config = loadOperatorConfig();
    const scopeId = uuid(id);
    if (!config.xClientId || !config.xClientSecret || !accountId) {
      response.redirect(`${config.appBaseUrl}/login/error?reason=unavailable`);
      return;
    }
    const actor = await authenticatedSession(this.database.getPool(), request);
    const started = await beginOAuthAttempt(this.database.getPool(), {
      actorUserId: actor.userId,
      sessionId: actor.sessionId,
      scopeId,
      provider: "x",
      intendedAccountId: uuid(accountId),
      returnPath: `/scopes/${scopeId}/accounts`,
      encryptionKey: config.credentialEncryptionKey,
    });
    response.redirect(xAuthorizationUrl({
      clientId: config.xClientId,
      redirectUri: `${config.appBaseUrl}/api/v1/oauth/callback`,
      state: started.state,
      codeChallenge: started.codeChallenge,
    }));
  }

  @Post("scopes/:scopeId/oauth/start")
  async start(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actor = await authenticatedSession(pool, request, true);
    const config = loadOperatorConfig();
    const started = await beginOAuthAttempt(pool, {
      actorUserId: actor.userId,
      sessionId: actor.sessionId,
      scopeId: uuid(id),
      provider: textField(request.body?.provider, 32),
      ...(request.body?.intendedAccountId === undefined ? {} : { intendedAccountId: uuid(request.body.intendedAccountId) }),
      returnPath: request.body?.returnPath,
      encryptionKey: config.credentialEncryptionKey,
    });
    return { state: started.state, nonce: started.nonce, codeChallenge: started.codeChallenge, expiresAt: started.expiresAt, returnPath: started.returnPath };
  }

  @Post("scopes/:scopeId/accounts/:accountId/refresh")
  async refresh(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const config = loadOperatorConfig();
    return requestAccountRefresh(pool, async () => (await this.database.getQueue()).boss, {
      actorUserId, scopeId: uuid(id), accountId: uuid(accountId), requestIdentity: textField(request.body?.requestIdentity, 96),
      registry: this.registry, paidCollectionEnabled: config.paidCollectionEnabled,
    });
  }

  /** Whether an account's source can collect here at all, and what it provides. A disabled source is not a failure. */
  private sourceOf(adapterVersion: string | null): { state: "NOT_CONNECTED" | "DISABLED" | "AVAILABLE"; provides: string[]; missing: string[] } {
    if (!adapterVersion) return { state: "NOT_CONNECTED", provides: [], missing: [] };
    const runtime = this.registry.resolve(adapterVersion);
    if (!runtime?.available || !supportsPurpose(runtime.definition, "POST_METRICS")) return { state: "DISABLED", provides: [], missing: [] };
    const { postMetrics, accountMetrics } = runtime.definition;
    return { state: "AVAILABLE", provides: [...postMetrics.fields, ...(accountMetrics.supported ? accountMetrics.fields : [])], missing: missingCapabilities(runtime.definition) };
  }

  @Get("scopes/:scopeId/collection-status")
  async collection(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    const scopeId = uuid(id);
    const config = loadOperatorConfig();
    // Attempt and success freshness, holds, schedules, in-flight work and usage. Estimated and
    // provider-reported usage stay separate; allowance state is installation-wide and carries no scope data.
    const accounts = await collectionStatus(pool, { actorUserId, scopeId });
    const usage = await providerUsageSummary(pool, { actorUserId, scopeId });
    const allowance = await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: config.paidCollectionEnabled });
    const held = (await outboundHold(pool)) !== null;
    return { outboundHeld: held, accounts: accounts.map((account) => ({ ...account, source: this.sourceOf(account.adapterVersion) })), usage, allowance: { x: allowance }, connectable: { x: Boolean(config.xClientId && config.xClientSecret) } };
  }

  @Post("scopes/:scopeId/accounts/:accountId/posts")
  async createPost(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const scopeId = uuid(id);
    const created = await createManualPost(pool, {
      actorUserId,
      scopeId,
      accountId: uuid(accountId),
      dedupKey: textField(request.body?.dedupKey, 120),
      publishedAt: optionalText(request.body?.publishedAt, 40) ?? null,
    });
    return { ...created, scopeId };
  }

  @Post("scopes/:scopeId/posts/:postId/observations")
  async observePost(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id);
    const post = uuid(postId);
    const pool = this.database.getPool();
    // Permission first: an outsider gets the same refusal whether or not the post exists.
    const actorUserId = await authenticatedUser(pool, request, true);
    await withTransaction(pool, (client) => authorize(client, actorUserId, scopeId, "import_metrics"));
    const found = await pool.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2", [post, scopeId]);
    const accountId = found.rows[0]?.account_id;
    if (!accountId) throw new ContractError("NOT_FOUND");
    return this.observe(scopeId, accountId, post, request);
  }

  @Post("scopes/:scopeId/accounts/:accountId/posts/:postId/observations")
  async observe(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    // The import rules: blank is missing (never zero), an integer is exact, `1.2K` stays an approximate display.
    const metrics = (["likes", "replies", "reposts", "impressions"] as const).flatMap((name) => {
      const value = optionalText(request.body?.[name], 32);
      return value === undefined ? [] : [parseImportCount(value, name)];
    });
    if (metrics.length === 0) throw new ContractError("VALIDATION_ERROR");
    return addManualObservation(pool, {
      actorUserId,
      scopeId: uuid(id),
      accountId: uuid(accountId),
      postId: uuid(postId),
      observedAt: textField(request.body?.observedAt, 40),
      collectedAt: new Date().toISOString(),
      observationKey: textField(request.body?.observationKey, 120),
      metrics,
    });
  }

  @Get("scopes/:scopeId/posts")
  async posts(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return listScopePosts(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) });
  }

  @Get("scopes/:scopeId/posts/:postId/series")
  async series(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    return postSeries(pool, { actorUserId, scopeId: uuid(id), postId: uuid(postId) });
  }

  @Get("oauth/callback")
  async callback(@Query("code") code: string | undefined, @Query("state") state: string | undefined, @Req() request: ApiRequest, @Res() response: { redirect: (url: string) => void }): Promise<void> {
    const config = loadOperatorConfig();
    if (!code || !state || !config.xClientId || !config.xClientSecret) {
      response.redirect(`${config.appBaseUrl}/login/error?reason=unavailable`);
      return;
    }
    try {
      const actor = await authenticatedSession(this.database.getPool(), request);
      const saved = await saveXLogin(this.database.getPool(), {
        state, code, actorUserId: actor.userId, sessionId: actor.sessionId,
        clientId: config.xClientId, clientSecret: config.xClientSecret,
        redirectUri: `${config.appBaseUrl}/api/v1/oauth/callback`,
        keyring: credentialKeyring({
          activeKeyId: config.credentialEncryptionKeyId,
          activeKey: config.credentialEncryptionKey,
          previousKeys: config.credentialEncryptionPreviousKeys ?? null,
        }),
      });
      response.redirect(`${config.appBaseUrl}${saved.returnPath}?x=pending`);
    } catch {
      response.redirect(`${config.appBaseUrl}/login/error?reason=unavailable`);
    }
  }

  @Post("oauth/callback")
  callbackPost(): never {
    throw new ContractError("CAPABILITY_UNAVAILABLE");
  }
}
