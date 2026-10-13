import { Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { admitCollectionAttempt, addManualObservation, beginOAuthAttempt, createManualPost, createManualStub, disconnectVerifiedAccount, listAccountHealth, listScopePosts, postSeries } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { authenticatedSession, authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return textField(value, max);
}

@Controller()
export class AccountController {
  constructor(private readonly database: ApiDatabase) {}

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
    const admission = await admitCollectionAttempt(pool, {
      actorUserId,
      scopeId: uuid(id),
      accountId: uuid(accountId),
      requestIdentity: textField(request.body?.requestIdentity, 128),
      estimatedUsage: 1n,
      paid: true,
      paidCollectionEnabled: config.paidCollectionEnabled,
    });
    return admission;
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
    const found = await pool.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2", [post, scopeId]);
    const accountId = found.rows[0]?.account_id;
    if (!accountId) throw new ContractError("NOT_FOUND");
    return this.observe(scopeId, accountId, post, request);
  }

  @Post("scopes/:scopeId/accounts/:accountId/posts/:postId/observations")
  async observe(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const likes = textField(request.body?.likes, 32);
    const approximate = likes.includes(".") || /[A-Za-z]/.test(likes);
    return addManualObservation(pool, {
      actorUserId,
      scopeId: uuid(id),
      accountId: uuid(accountId),
      postId: uuid(postId),
      observedAt: textField(request.body?.observedAt, 40),
      collectedAt: textField(request.body?.observedAt, 40),
      observationKey: textField(request.body?.observationKey, 120),
      metrics: [{ name: "likes", availability: "PRESENT", quality: approximate ? "APPROXIMATE" : "EXACT", value: approximate ? undefined : likes, display: approximate ? likes : undefined }],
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
  @Post("oauth/callback")
  callback(): never {
    // Provider code exchange is not registered in this phase. Do not accept a
    // caller-supplied profile and do not consume a stored attempt.
    throw new ContractError("CAPABILITY_UNAVAILABLE");
  }
}
