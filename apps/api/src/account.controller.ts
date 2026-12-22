import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { collectionStatus, outboundHold, providerAllowanceState, providerUsageSummary, addManualObservation, authorize, beginOAuthAttempt, createManualPost, createManualStub, credentialKeyring, disconnectVerifiedAccount, decideAccountReview, listAccountHealth, listAccountReviews, listScopePosts, verifySavedLogin, parseImportCount, postSeries, saveXLogin, xAuthorizationUrl } from "@ca/identity";
import { X_ADAPTER_VERSION, missingCapabilities, postCountsPurpose, supportsPurpose, type CollectorRegistry, type IdentityEvidenceAdapter } from "@ca/domain";
import { requestAccountRefresh } from "@ca/queue";
import { COLLECTOR_REGISTRY, X_IDENTITY } from "./collector-registry.js";
import { ApiDatabase } from "./database.service.js";
import { authenticatedSession, authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return textField(value, max);
}

const MAX_MATCHES = 5;
/** `post.<id>` fields hold the X address or number of a post entered by hand. Blank ones are left out. */
function matchedPosts(body: Record<string, unknown> | undefined): Array<{ postId: string; externalPostId: string }> {
  const posts = Object.entries(body ?? {}).filter(([name, value]) => name.startsWith("post.") && value !== "").map(([name, value]) => {
    const number = /^(?:https:\/\/(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,50}\/status\/)?(\d{1,20})(?:[/?#].*)?$/.exec(textField(value, 300))?.[1];
    if (!number) throw new ContractError("VALIDATION_ERROR");
    return { postId: uuid(name.slice(5)), externalPostId: number };
  });
  if (posts.length > MAX_MATCHES) throw new ContractError("VALIDATION_ERROR");
  return posts;
}

@Controller()
export class AccountController {
  constructor(private readonly database: ApiDatabase, @Inject(COLLECTOR_REGISTRY) private readonly registry: CollectorRegistry, @Inject(X_IDENTITY) private readonly xIdentity: IdentityEvidenceAdapter | null) {}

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

  /**
   * Asks X whose login was saved, then verifies the handwritten row or reconnects the account. The one X read the API
   * makes: admitted and counted like every other, and refused for everyone while the operator has not opted in.
   */
  @Post("scopes/:scopeId/accounts/:accountId/verify")
  async verify(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const scopeId = uuid(id), account = uuid(accountId);
    // Permission and existence first: an outsider learns nothing about the switch.
    await withTransaction(pool, async (client) => {
      await authorize(client, actorUserId, scopeId, "manage_connector");
      const row = await client.query<{ platform: string }>("SELECT platform FROM scope_accounts WHERE id = $1 AND scope_id = $2", [account, scopeId]);
      if (!row.rows[0]) throw new ContractError("NOT_FOUND");
      if (row.rows[0].platform !== "x") throw new ContractError("CAPABILITY_UNAVAILABLE");
    });
    if (!this.xIdentity) throw new ContractError("CAPABILITY_UNAVAILABLE");
    const config = loadOperatorConfig();
    const result = await verifySavedLogin(pool, {
      actorUserId, scopeId, accountId: account, adapter: this.xIdentity, posts: matchedPosts(request.body),
      keyring: credentialKeyring({ activeKeyId: config.credentialEncryptionKeyId, activeKey: config.credentialEncryptionKey, previousKeys: config.credentialEncryptionPreviousKeys ?? null }),
    });
    return { accountId: result.accountId, status: result.outcome };
  }

  @Get("scopes/:scopeId/account-reviews")
  async reviews(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return listAccountReviews(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) });
  }

  /** Decides a same-scope duplicate from stored evidence. Nothing is asked of X. */
  @Post("scopes/:scopeId/account-reviews/:reviewId/decide")
  async decideReview(@Param("scopeId") id: string, @Param("reviewId") reviewId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const scopeId = uuid(id), review = uuid(reviewId);
    await withTransaction(pool, (client) => authorize(client, actorUserId, scopeId, "manage_connector"));
    const decision = request.body?.decision;
    if (decision !== "approve" && decision !== "reject") throw new ContractError("VALIDATION_ERROR");
    return decideAccountReview(pool, { actorUserId, scopeId, reviewId: review, decision });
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
  private sourceOf(adapterVersion: string | null): { state: "NOT_CONNECTED" | "DISABLED" | "AVAILABLE"; provides: string[]; missing: string[]; postCountsWith: string } {
    if (!adapterVersion) return { state: "NOT_CONNECTED", provides: [], missing: [], postCountsWith: "POST_METRICS" };
    const runtime = this.registry.resolve(adapterVersion);
    if (!runtime?.available || !supportsPurpose(runtime.definition, postCountsPurpose(runtime.definition)) || !runtime.definition.postMetrics.supported) return { state: "DISABLED", provides: [], missing: [], postCountsWith: "POST_METRICS" };
    const { postMetrics, accountMetrics } = runtime.definition;
    return { state: "AVAILABLE", provides: [...postMetrics.fields, ...(accountMetrics.supported ? accountMetrics.fields : [])], missing: missingCapabilities(runtime.definition), postCountsWith: postCountsPurpose(runtime.definition) };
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
    const spending = this.registry.resolve(X_ADAPTER_VERSION)?.spending;
    const allowance = await providerAllowanceState(pool, { provider: "x", paidCollectionEnabled: config.paidCollectionEnabled, ...(spending ? { spending } : {}) });
    const held = (await outboundHold(pool)) !== null;
    return { outboundHeld: held, accounts: accounts.map((account) => ({ ...account, source: this.sourceOf(account.adapterVersion) })), usage, allowance: { x: allowance }, connectable: { x: Boolean(config.xClientId && config.xClientSecret) }, checkable: { x: this.xIdentity !== null } };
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
