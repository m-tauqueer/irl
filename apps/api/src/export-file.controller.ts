import type { Readable } from "node:stream";
import { Controller, Get, Param, Post, Query, Req, Res } from "@nestjs/common";
import { ContractError, apiErrorBody } from "@ca/contracts";
import { EXPORT_FILE_LIMITS, ExportFileError, parseInstant } from "@ca/domain";
import { ExportImportRefusal, assertExportTarget, commitExportImport, inspectExportFile, listImports, previewExportImport, undoImport } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";

interface Reply { status(code: number): unknown }

/**
 * The raw bytes of one upload, sent as application/octet-stream so that the shared JSON parser and its smaller limit
 * never see them. Called only after access was checked. Too many bytes are counted but not kept.
 */
async function uploaded(request: ApiRequest): Promise<Buffer> {
  if (!/^application\/octet-stream\b/i.test(request.header("content-type") ?? "")) throw new ContractError("VALIDATION_ERROR");
  const stream = request as unknown as Readable;
  const chunks: Buffer[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= EXPORT_FILE_LIMITS.maxBytes) { chunks.push(chunk); return; }
      // Answer now. The rest is still read and dropped, so the connection stays usable for the next request.
      chunks.length = 0;
      stream.off("data", data);
      stream.resume();
      reject(new ExportFileError("TOO_LARGE", String(EXPORT_FILE_LIMITS.maxBytes)));
    };
    stream.on("data", data);
    stream.once("end", resolve);
    // The sender is gone before the end: there is nobody to answer.
    stream.once("error", () => reject(new ContractError("VALIDATION_ERROR")));
    stream.once("close", () => reject(new ContractError("VALIDATION_ERROR")));
  });
  return Buffer.concat(chunks, size);
}

/** A refusal names its reason, so the page can say what was found and what would work. Nothing else is revealed. */
async function answer<T>(reply: Reply, work: () => Promise<T>): Promise<T | object> {
  try { return await work(); } catch (error) {
    if (!(error instanceof ExportFileError || error instanceof ExportImportRefusal)) throw error;
    reply.status(422);
    return { ...apiErrorBody("IMPORT_INVALID"), reason: error.reason, found: error.found, at: error instanceof ExportImportRefusal ? error.at : null };
  }
}

/** Uploading a platform's own export file (decision 0027). Personal owners and workspace owners/admins only. */
@Controller()
export class ExportFileController {
  constructor(private readonly database: ApiDatabase) {}

  /** Says what the file is. Nothing is stored. */
  @Post("scopes/:scopeId/accounts/:accountId/export-files/inspect")
  async inspect(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest, @Res({ passthrough: true }) reply: Reply) {
    const pool = this.database.getPool();
    const target = { actorUserId: await authenticatedUser(pool, request, true), scopeId: uuid(id), accountId: uuid(accountId) };
    return answer(reply, async () => {
      await assertExportTarget(pool, target);
      return inspectExportFile(pool, { ...target, bytes: await uploaded(request) });
    });
  }

  /** `downloadedAt` is the time the person confirmed. It is never assumed: without it the request is refused. */
  @Post("scopes/:scopeId/accounts/:accountId/export-files/preview")
  async preview(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Query("downloadedAt") downloadedAt: unknown, @Query("restoreWithdrawn") restore: unknown, @Req() request: ApiRequest, @Res({ passthrough: true }) reply: Reply) {
    const pool = this.database.getPool();
    const target = { actorUserId: await authenticatedUser(pool, request, true), scopeId: uuid(id), accountId: uuid(accountId) };
    return answer(reply, async () => {
      await assertExportTarget(pool, target);
      const readAt = parseInstant(textField(downloadedAt, 40));
      if (!readAt) throw new ContractError("VALIDATION_ERROR");
      return previewExportImport(pool, { ...target, readAt, restoreWithdrawn: restore === "true", bytes: await uploaded(request) });
    });
  }

  @Post("scopes/:scopeId/export-files/:importId/commit")
  async commit(@Param("scopeId") id: string, @Param("importId") importId: string, @Req() request: ApiRequest, @Res({ passthrough: true }) reply: Reply) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const { expectedReadings, expectedPosts, acceptSkipped, confirmAccount } = request.body ?? {};
    if (!Number.isSafeInteger(expectedReadings) || !Number.isSafeInteger(expectedPosts) || (acceptSkipped !== undefined && typeof acceptSkipped !== "boolean") || (confirmAccount !== undefined && typeof confirmAccount !== "boolean")) throw new ContractError("VALIDATION_ERROR");
    return answer(reply, () => commitExportImport(pool, { actorUserId, scopeId: uuid(id), importId: uuid(importId), expectedReadings: expectedReadings as number, expectedPosts: expectedPosts as number, acceptSkipped: acceptSkipped === true, confirmAccount: confirmAccount === true }));
  }

  /** The newest imports of every format, for the list with the undo buttons. */
  @Get("scopes/:scopeId/imports")
  async list(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return listImports(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id) });
  }

  /** Withdraws what one import stored. Asking again gives the first answer. */
  @Post("scopes/:scopeId/imports/:importId/undo")
  async undo(@Param("scopeId") id: string, @Param("importId") importId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return undoImport(pool, { actorUserId: await authenticatedUser(pool, request, true), scopeId: uuid(id), importId: uuid(importId) });
  }
}
