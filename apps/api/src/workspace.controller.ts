import { Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { withTransaction } from "@ca/database";
import { ContractError } from "@ca/contracts";
import { acceptInvite, authorize, beginErasure, createInvite, createWorkspace, eraseScope, leaveWorkspace, listAuthorizedScopes, previewInvite, removeMember, requireScopedPost, revokeInvite, transferOwner, type ErasurePreview } from "@ca/identity";
import { ApiDatabase } from "./database.service.js";
import { createOperationId, writeLog } from "@ca/observability";
import { authenticatedSession, authenticatedUser, textField, uuid, type ApiRequest } from "./http-contract.js";

@Controller()
export class WorkspaceController {
  constructor(private readonly database: ApiDatabase) {}
  @Get("scopes")
  async scopes(@Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request);
    return withTransaction(pool, (client) => listAuthorizedScopes(client, userId));
  }
  @Get("scopes/:scopeId")
  async scope(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id);
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request);
    return withTransaction(pool, async (client) => {
      const actor = await authorize(client, userId, scopeId, "read");
      const row = await client.query<{ kind: string; name: string }>("SELECT kind, COALESCE(workspace_name, 'Personal') AS name FROM scopes WHERE id = $1", [scopeId]);
      return { scopeId, userId, role: actor.role, ...row.rows[0] };
    });
  }
  @Post("workspaces")
  async create(@Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const ownerUserId = await authenticatedUser(pool, request, true);
    return createWorkspace(pool, { ownerUserId, name: textField(request.body?.name, 120) });
  }
  @Get("scopes/:scopeId/posts/:postId")
  async post(@Param("scopeId") id: string, @Param("postId") post: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id), postId = uuid(post);
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request);
    return withTransaction(pool, async (client) => {
      await authorize(client, userId, scopeId, "read");
      await requireScopedPost(client, scopeId, postId);
      return { scopeId, postId };
    });
  }
  /** Shows what an erasure would remove and opens a ten-minute confirmation for this session. Removes nothing. */
  @Post("scopes/:scopeId/erasure")
  async askErasure(@Param("scopeId") id: string, @Req() request: ApiRequest): Promise<{ status: "ASKED" } & ErasurePreview> {
    const pool = this.database.getPool();
    const actor = await authenticatedSession(pool, request, true);
    return { status: "ASKED", ...await beginErasure(pool, { actorUserId: actor.userId, sessionId: actor.sessionId, scopeId: uuid(id) }) };
  }
  @Post("scopes/:scopeId/erasure/confirm")
  async erase(@Param("scopeId") id: string, @Req() request: ApiRequest): Promise<{ ok: true; signIn: "REMOVED" | "KEPT" | null }> {
    const pool = this.database.getPool();
    const actor = await authenticatedSession(pool, request, true);
    const erased = await eraseScope(pool, { actorUserId: actor.userId, sessionId: actor.sessionId, scopeId: uuid(id), confirmation: uuid(request.body?.confirmation), phrase: textField(request.body?.phrase, 120) });
    // The same opaque ids as the tombstones: an operator who loses the disk can complete the erasure list from the log.
    for (const item of erased.tombstones) writeLog({ service: "api", operationId: createOperationId(), outcome: "erased", message: `erasure ${item.kind} ${item.id}` });
    return { ok: true, signIn: erased.signIn };
  }
  @Post("scopes/:scopeId/refresh")
  async refresh(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id);
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request, true);
    await withTransaction(pool, (client) => authorize(client, userId, scopeId, "refresh"));
    // There is no collector/refresh handler before Phase 4. A reservation or
    // 202 acknowledgement would misleadingly claim a command was scheduled.
    throw new ContractError("CAPABILITY_UNAVAILABLE");
  }
  @Get("workspaces/:scopeId")
  async settings(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id);
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request);
    return withTransaction(pool, async (client) => {
      const actor = await authorize(client, userId, scopeId, "read");
      if (actor.role === "PERSONAL_OWNER") throw new ContractError("FORBIDDEN_SCOPE");
      const members = await client.query<{ userId: string; email: string; role: string }>(
        `SELECT users.id AS "userId", users.email, memberships.role FROM memberships JOIN users ON users.id = memberships.user_id
         WHERE memberships.scope_id = $1 AND memberships.status = 'ACTIVE' ORDER BY memberships.role, users.email`, [scopeId],
      );
      const invites = actor.role === "MEMBER" ? [] : (await client.query(
        `SELECT id AS "inviteId", intended_email AS email, role, expires_at AS "expiresAt" FROM invites
         WHERE scope_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()
           AND ($2 = 'OWNER' OR role = 'MEMBER') ORDER BY expires_at, id`, [scopeId, actor.role],
      )).rows;
      const scope = await client.query<{ name: string }>("SELECT workspace_name AS name FROM scopes WHERE id = $1", [scopeId]);
      return { scopeId, userId, role: actor.role, name: scope.rows[0]!.name, members: members.rows, invites };
    });
  }
  @Post("workspaces/:scopeId/invites")
  async invite(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const scopeId = uuid(id), pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    const email = textField(request.body?.email).toLowerCase();
    const role = request.body?.role;
    if (role !== "ADMIN" && role !== "MEMBER") throw new ContractError("VALIDATION_ERROR");
    if (!loadOperatorConfig().googleAllowedHostedDomains.includes(email.split("@")[1] ?? "")) throw new ContractError("VALIDATION_ERROR");
    const invite = await createInvite(pool, { actorUserId, scopeId, email, role });
    return { inviteId: invite.inviteId, inviteUrl: `${loadOperatorConfig().appBaseUrl}/invites/${invite.token}` };
  }
  @Post("workspaces/:scopeId/invites/:inviteId/revoke")
  async revoke(@Param("scopeId") id: string, @Param("inviteId") inviteId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    await revokeInvite(pool, { actorUserId, scopeId: uuid(id), inviteId: uuid(inviteId) });
    return { ok: true };
  }
  @Get("invites/:token")
  async preview(@Param("token") token: string) {
    return withTransaction(this.database.getPool(), (client) => previewInvite(client, token));
  }
  @Post("invites/:token/accept")
  async accept(@Param("token") token: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request, true);
    return acceptInvite(pool, { token, userId });
  }
  @Post("workspaces/:scopeId/leave")
  async leave(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const userId = await authenticatedUser(pool, request, true);
    await leaveWorkspace(pool, { userId, scopeId: uuid(id) });
    return { ok: true };
  }
  @Post("workspaces/:scopeId/transfer")
  async transfer(@Param("scopeId") id: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    await transferOwner(pool, { actorUserId, scopeId: uuid(id), nextOwnerUserId: uuid(request.body?.userId) });
    return { ok: true };
  }
  @Post("workspaces/:scopeId/members/:userId/remove")
  async remove(@Param("scopeId") id: string, @Param("userId") memberUserId: string, @Req() request: ApiRequest) {
    const pool = this.database.getPool();
    const actorUserId = await authenticatedUser(pool, request, true);
    await removeMember(pool, { actorUserId, scopeId: uuid(id), memberUserId: uuid(memberUserId) });
    return { ok: true };
  }
}
