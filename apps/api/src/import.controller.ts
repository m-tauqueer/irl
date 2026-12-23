import { Controller, Param, Post, Req } from "@nestjs/common";
import { ContractError } from "@ca/contracts";
import { commitImportBatch, previewImportBatch } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, uuid, type ApiRequest } from "./http-contract.js";

/** Import preview and commit. Personal owners and workspace owners/admins only; members are refused. */
@Controller()
export class ImportController {
  constructor(private readonly database: ApiDatabase) {}

  @Post("scopes/:scopeId/imports/preview")
  async preview(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    // The content is checked for size, format version, columns and rows; nothing is written but the preview.
    return previewImportBatch(pool, { actorUserId, scopeId: uuid(id), accountId: uuid(request.body?.accountId), format: request.body?.format, content: request.body?.content, restoreWithdrawn: request.body?.restoreWithdrawn === true });
  }

  @Post("scopes/:scopeId/imports/:importId/commit")
  async commit(@Param("scopeId") id: string, @Param("importId") importId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const expected = request.body?.expectedAdditions;
    const expectedAdditions = typeof expected === "number" ? expected : typeof expected === "string" && /^\d{1,5}$/.test(expected) ? Number(expected) : Number.NaN;
    const accept = request.body?.acceptExcluded;
    if (!Number.isSafeInteger(expectedAdditions) || (accept !== undefined && typeof accept !== "boolean")) throw new ContractError("VALIDATION_ERROR");
    return commitImportBatch(pool, { actorUserId, scopeId: uuid(id), importId: uuid(importId), expectedAdditions, acceptExcluded: accept === true });
  }
}
