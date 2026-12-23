import { Controller, Get, Inject, Param, Post, Req } from "@nestjs/common";
import { ContractError } from "@ca/contracts";
import { addFollowerReading, addPostReading, correctFollowerReading, correctPostReading, createManualPost, editManualPost, listQuickUpdate, readPostEntry, removeManualPost, renameAccountDisplay, saveQuickUpdate, withdrawFollowerReading, withdrawPostReading, type PostChanges } from "@ca/identity";
import { POST_NAME_MAX, POST_TEXT_MAX, readCounts, type MetricDraft } from "@ca/domain";
import { ApiDatabase } from "./database.service.js";
import { authenticatedUser, optionalText, textField, uuid, type ApiRequest } from "./http-contract.js";

type Body = Record<string, unknown> | undefined;
/** Counts somebody saw. A blank field on a new reading is left out: missing, never 0. */
const seen = (body: Body, names?: readonly string[]): MetricDraft[] => readCounts(body ?? {}, names).filter((metric) => metric.availability === "PRESENT");
/** One name per submission, so a double press or a retry after a lost answer stores once. */
const entryKey = (body: Body): string => textField(body?.observationKey, 120);
/** Left out: keep it. Blank: clear it. */
const change = (value: unknown, max: number): string | null | undefined => value === undefined ? undefined : value === null || value === "" ? null : textField(value, max);

/**
 * Putting data in by hand (decision 0025): posts, their readings, follower counts and the quick update. Personal
 * owners and workspace owners or admins only; each function checks that and the scope before it looks anything up.
 */
@Controller()
export class EntryController {
  constructor(@Inject(ApiDatabase) private readonly database: ApiDatabase) {}

  private async actor(request: ApiRequest, scopeId: string) {
    const pool = this.database.getPool();
    return { pool, actorUserId: await authenticatedUser(pool, request, true), scopeId: uuid(scopeId) };
  }

  @Post("scopes/:scopeId/accounts/:accountId/rename")
  async rename(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    await renameAccountDisplay(pool, { ...who, accountId: uuid(accountId), displayHandle: textField(request.body?.displayHandle, 300), allowDuplicate: request.body?.allowDuplicate === true || request.body?.allowDuplicate === "true" });
    return { ok: true };
  }

  /** `post` is a link or the text; `dedupKey` an own name. Counts and `observedAt` are optional and stored with the post. */
  @Post("scopes/:scopeId/accounts/:accountId/posts")
  async createPost(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    const { body } = request;
    const metrics = seen(body);
    const { postId, snapshotId } = await createManualPost(pool, {
      ...who, accountId: uuid(accountId),
      dedupKey: optionalText(body?.dedupKey, POST_NAME_MAX) ?? null,
      post: optionalText(body?.post, POST_TEXT_MAX * 2) ?? null,
      publishedAt: optionalText(body?.publishedAt, 40) ?? null,
      entryKey: optionalText(body?.observationKey, 120) ?? null,
      reading: metrics.length > 0 ? { metrics, observedAt: optionalText(body?.observedAt, 40) ?? new Date().toISOString(), observationKey: optionalText(body?.observationKey, 120) ?? "first" } : null,
    });
    return { postId, snapshotId, scopeId: who.scopeId };
  }

  @Get("scopes/:scopeId/posts/:postId/entry")
  async postEntry(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    return readPostEntry(pool, { actorUserId: await authenticatedUser(pool, request), scopeId: uuid(id), postId: uuid(postId) });
  }

  @Post("scopes/:scopeId/posts/:postId/edit")
  async editPost(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    const { body } = request;
    const changes: PostChanges = {
      ...(body?.name === undefined ? {} : { name: typeof body.name === "string" ? body.name.slice(0, 1000) : textField(body.name) }),
      ...(body?.url === undefined ? {} : { url: change(body.url, 2000) ?? null }),
      ...(body?.text === undefined ? {} : { text: change(body.text, POST_TEXT_MAX * 2) ?? null }),
      ...(body?.publishedAt === undefined ? {} : { publishedAt: change(body.publishedAt, 40) ?? null }),
    };
    if (Object.keys(changes).length === 0) throw new ContractError("VALIDATION_ERROR");
    return editManualPost(pool, { ...who, postId: uuid(postId), changes });
  }

  @Post("scopes/:scopeId/posts/:postId/remove")
  async removePost(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    return removeManualPost(pool, { ...who, postId: uuid(postId) });
  }

  @Post("scopes/:scopeId/posts/:postId/observations")
  async addReading(@Param("scopeId") id: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    return this.reading(id, undefined, postId, request);
  }

  @Post("scopes/:scopeId/accounts/:accountId/posts/:postId/observations")
  async addAccountReading(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Param("postId") postId: string, @Req() request: ApiRequest) {
    return this.reading(id, uuid(accountId), postId, request);
  }

  private async reading(id: string, accountId: string | undefined, postId: string, request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    const { body } = request;
    return addPostReading(pool, { ...who, postId: uuid(postId), ...(accountId === undefined ? {} : { accountId }), observedAt: textField(body?.observedAt, 40), observationKey: entryKey(body), metrics: seen(body) });
  }

  @Post("scopes/:scopeId/posts/:postId/observations/:readingId/correct")
  async correctReading(@Param("scopeId") id: string, @Param("postId") postId: string, @Param("readingId") readingId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    return correctPostReading(pool, { ...who, postId: uuid(postId), snapshotId: uuid(readingId), observationKey: entryKey(request.body), metrics: readCounts(request.body ?? {}) });
  }

  @Post("scopes/:scopeId/posts/:postId/observations/:readingId/withdraw")
  async withdrawReading(@Param("scopeId") id: string, @Param("postId") postId: string, @Param("readingId") readingId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    return withdrawPostReading(pool, { ...who, postId: uuid(postId), snapshotId: uuid(readingId) });
  }

  @Post("scopes/:scopeId/accounts/:accountId/followers")
  async addFollowers(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    const { body } = request;
    return addFollowerReading(pool, { ...who, accountId: uuid(accountId), observedAt: textField(body?.observedAt, 40), observationKey: entryKey(body), metrics: seen(body, ["followers"]) });
  }

  @Post("scopes/:scopeId/accounts/:accountId/followers/:readingId/correct")
  async correctFollowers(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Param("readingId") readingId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    return correctFollowerReading(pool, { ...who, accountId: uuid(accountId), snapshotId: uuid(readingId), observationKey: entryKey(request.body), metrics: readCounts(request.body ?? {}, ["followers"]) });
  }

  @Post("scopes/:scopeId/accounts/:accountId/followers/:readingId/withdraw")
  async withdrawFollowers(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Param("readingId") readingId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    return withdrawFollowerReading(pool, { ...who, accountId: uuid(accountId), snapshotId: uuid(readingId) });
  }

  @Get("scopes/:scopeId/accounts/:accountId/quick-update")
  async quickUpdate(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request);
    return listQuickUpdate(pool, { actorUserId, scopeId: uuid(id), accountId: uuid(accountId) });
  }

  /** All or nothing. A refused row is named with its reason, and nothing is stored. */
  @Post("scopes/:scopeId/accounts/:accountId/quick-update")
  async saveQuick(@Param("scopeId") id: string, @Param("accountId") accountId: string, @Req() request: ApiRequest) {
    const { pool, ...who } = await this.actor(request, id);
    const { body } = request;
    if (!Array.isArray(body?.posts)) throw new ContractError("VALIDATION_ERROR");
    const posts = body.posts.map((row: unknown) => {
      if (typeof row !== "object" || row === null || Array.isArray(row)) throw new ContractError("VALIDATION_ERROR");
      const { postId, ...values } = row as Record<string, unknown>;
      return { postId: uuid(postId), values };
    });
    return saveQuickUpdate(pool, { ...who, accountId: uuid(accountId), observedAt: textField(body.observedAt, 40), observationKey: entryKey(body), posts });
  }
}
