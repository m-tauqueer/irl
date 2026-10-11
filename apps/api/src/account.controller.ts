import { Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { beginOAuthAttempt, createManualStub, disconnectVerifiedAccount, listAccountHealth } from "@ca/identity";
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

  @Get("oauth/callback")
  @Post("oauth/callback")
  callback(): never {
    // Provider code exchange is not registered in this phase. Do not accept a
    // caller-supplied profile and do not consume a stored attempt.
    throw new ContractError("CAPABILITY_UNAVAILABLE");
  }
}
