import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError, type ApiErrorCode } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { randomToken, sha256 } from "./crypto.js";

export type ScopeAction = "read" | "refresh" | "generate_ai" | "manage_connector" | "import_metrics" | "delete_own_report" | "delete_report" | "invite_member" | "invite_admin" | "remove_member" | "transfer_owner" | "leave" | "erase_scope";
export interface ActorAccess { userId: string; scopeId: string; role: "PERSONAL_OWNER" | "OWNER" | "ADMIN" | "MEMBER" }
const MEMBER_ACTIONS = new Set<ScopeAction>(["read", "refresh", "generate_ai", "delete_own_report", "leave"]);
const ADMIN_ACTIONS = new Set<ScopeAction>([...MEMBER_ACTIONS, "manage_connector", "import_metrics", "delete_report", "invite_member", "remove_member"]);
const OWNER_ACTIONS = new Set<ScopeAction>([...ADMIN_ACTIONS, "invite_admin", "transfer_owner", "erase_scope"]);
const PERSONAL_ACTIONS = new Set<ScopeAction>(["read", "refresh", "generate_ai", "delete_own_report", "delete_report", "manage_connector", "import_metrics", "erase_scope"]);
const ROLE_ACTIONS: Record<ActorAccess["role"], Set<ScopeAction>> = { PERSONAL_OWNER: PERSONAL_ACTIONS, OWNER: OWNER_ACTIONS, ADMIN: ADMIN_ACTIONS, MEMBER: MEMBER_ACTIONS };
/** For what an authorized reader is offered. A change itself still needs authorize. */
export const roleAllows = (role: ActorAccess["role"], action: ScopeAction): boolean => ROLE_ACTIONS[role].has(action);

async function activeUser(client: pg.PoolClient, userId: string): Promise<{ email: string; hosted_domain: string }> {
  const result = await client.query<{ email: string; hosted_domain: string }>("SELECT email, hosted_domain FROM users WHERE id = $1 AND status = 'ACTIVE' FOR SHARE", [userId]);
  if (!result.rows[0]) throw new ContractError("UNAUTHENTICATED");
  return result.rows[0];
}
async function lockWorkspace(client: pg.PoolClient, scopeId: string): Promise<void> {
  const result = await client.query("SELECT id FROM scopes WHERE id = $1 AND kind = 'WORKSPACE' AND lifecycle = 'ACTIVE' FOR UPDATE", [scopeId]);
  if (result.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
}
async function audit(client: pg.PoolClient, scopeId: string, actorUserId: string, action: string, targetIds: string[]): Promise<void> {
  await insertAuditEvent(client, { scopeId, actorUserId, action, targetIds, operationId: randomUUID() });
}

export async function createWorkspace(pool: pg.Pool, input: { ownerUserId: string; name: string }): Promise<{ scopeId: string }> {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 120) throw new ContractError("VALIDATION_ERROR");
  return withTransaction(pool, async (client) => {
    await activeUser(client, input.ownerUserId);
    const scopeId = randomUUID();
    await client.query("INSERT INTO scopes (id, kind, workspace_name, lifecycle) VALUES ($1, 'WORKSPACE', $2, 'ACTIVE')", [scopeId, input.name.trim()]);
    await client.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [scopeId, input.ownerUserId]);
    await audit(client, scopeId, input.ownerUserId, "workspace.create", [scopeId]);
    return { scopeId };
  });
}

export async function authorize(client: pg.PoolClient, userId: string, scopeId: string, action: ScopeAction, allowedHostedDomains?: string[]): Promise<ActorAccess> {
  return authorizeWith(client, userId, scopeId, action, allowedHostedDomains, false);
}

/** `erasing` is for the erasure itself: everyone else is refused while one is running. */
export async function authorizeWith(client: pg.PoolClient, userId: string, scopeId: string, action: ScopeAction, allowedHostedDomains: string[] | undefined, erasing: boolean): Promise<ActorAccess> {
  const user = await activeUser(client, userId);
  if (allowedHostedDomains && !allowedHostedDomains.includes("*") && !allowedHostedDomains.includes(user.hosted_domain)) throw new ContractError("UNAUTHENTICATED");
  // Shared locks last through a caller's transaction, fencing deactivation,
  // membership removal and scope deletion until its authorized commit finishes.
  const scope = await client.query<{ kind: string; personal_owner_user_id: string | null; lifecycle: string; erasing: boolean }>(
    `SELECT kind, personal_owner_user_id, lifecycle, EXISTS (SELECT 1 FROM erasure_confirmations WHERE scope_id = scopes.id AND started_at > clock_timestamp() - interval '2 minutes') AS erasing
     FROM scopes WHERE id = $1 FOR SHARE`, [scopeId],
  );
  const row = scope.rows[0];
  if (!row || row.lifecycle !== "ACTIVE" || (row.erasing && !erasing)) throw new ContractError("FORBIDDEN_SCOPE");
  if (row.kind === "PERSONAL") {
    if (row.personal_owner_user_id !== userId) throw new ContractError("FORBIDDEN_SCOPE");
    if (!PERSONAL_ACTIONS.has(action)) throw new ContractError("INSUFFICIENT_ROLE");
    return { userId, scopeId, role: "PERSONAL_OWNER" };
  }
  const membership = await client.query<{ role: ActorAccess["role"]; status: string }>(
    "SELECT role, status FROM memberships WHERE scope_id = $1 AND user_id = $2 FOR SHARE", [scopeId, userId],
  );
  const member = membership.rows[0];
  if (!member || member.status !== "ACTIVE") throw new ContractError("FORBIDDEN_SCOPE");
  if (!roleAllows(member.role, action)) throw new ContractError("INSUFFICIENT_ROLE");
  return { userId, scopeId, role: member.role };
}

export const COMMAND_ADMISSION_LOCK = "irl.command-admission";

// Command admission counts requests only. Outbound provider units, account cooldown/concurrency and
// provider allowance are checked again for every attempt by admitProviderAttempt (budgets.ts).
export async function admitMeteredAction(pool: pg.Pool, input: { userId: string; scopeId: string; action: "refresh" | "generate_ai"; requestIdentity: string }): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    // Serialize the complete installation/scope/requester reservation decision,
    // including idempotency lookup. Never upgrade a shared scope lock to write.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [COMMAND_ADMISSION_LOCK]);
    await authorize(client, input.userId, input.scopeId, input.action);
    return reserveCommandWith(client, input);
  });
}

/**
 * The reservation step of admitMeteredAction for a caller that already holds COMMAND_ADMISSION_LOCK and
 * authorized the action in the same transaction. Returns false for a replay of the same request identity.
 */
export async function reserveCommandWith(client: pg.PoolClient, input: { userId: string; scopeId: string; action: "refresh" | "generate_ai"; requestIdentity: string }): Promise<boolean> {
  if (typeof input.requestIdentity !== "string" || !input.requestIdentity.trim() || input.requestIdentity.length > 128) throw new ContractError("VALIDATION_ERROR");
  const existing = await client.query<{ actor_user_id: string; allowance_type: string; state: string }>(
    "SELECT actor_user_id, allowance_type, state FROM budget_reservations WHERE scope_id = $1 AND request_identity = $2", [input.scopeId, input.requestIdentity],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].actor_user_id !== input.userId || existing.rows[0].allowance_type !== input.action || existing.rows[0].state === "RELEASED") throw new ContractError("CONFLICT");
    return false;
  }
  const limits = await client.query<{ scope_id: string | null; user_id: string | null; refresh_request_limit: number; ai_request_limit: number; effective_version: number }>(
    `SELECT scope_id, user_id, refresh_request_limit, ai_request_limit, effective_version FROM usage_policies
     WHERE (scope_id IS NULL OR scope_id = $1) AND (user_id IS NULL OR user_id = $2)
     ORDER BY effective_version DESC, id`, [input.scopeId, input.userId],
  );
  const installation = limits.rows.find((row) => row.scope_id === null && row.user_id === null);
  if (!installation) throw new ContractError("BUDGET_EXHAUSTED");
  // Local policies tighten the global ceiling. Each policy constrains the
  // aggregate for its dimension; actor-specific rows are never global rows.
  const policies = [installation, ...limits.rows.filter((row, index, rows) =>
    (row.scope_id !== null || row.user_id !== null) && rows.findIndex((item) => item.scope_id === row.scope_id && item.user_id === row.user_id) === index,
  )];
  for (const policy of policies) {
    const limit = input.action === "refresh" ? policy.refresh_request_limit : policy.ai_request_limit;
    const used = await client.query<{ used: string }>(
      `SELECT COALESCE(sum(reserved_quantity), 0)::text AS used FROM budget_reservations
       WHERE allowance_type = $1 AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')
         AND ($2::uuid IS NULL OR scope_id = $2) AND ($3::uuid IS NULL OR actor_user_id = $3)`,
      [input.action, policy.scope_id, policy.user_id],
    );
    if (limit <= 0 || BigInt(used.rows[0]?.used ?? "0") >= BigInt(limit)) throw new ContractError("BUDGET_EXHAUSTED");
  }
  await client.query(
    `INSERT INTO budget_reservations (id, request_identity, scope_id, actor_user_id, allowance_type, reserved_quantity, state, estimate_version)
     VALUES ($1, $2, $3, $4, $5, 1, 'PENDING', $6)`,
    [randomUUID(), input.requestIdentity, input.scopeId, input.userId, input.action, installation.effective_version],
  );
  return true;
}

export async function createInvite(pool: pg.Pool, input: { actorUserId: string; scopeId: string; email: string; role: "ADMIN" | "MEMBER" }): Promise<{ inviteId: string; token: string }> {
  if (typeof input.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()) || input.email.length > 254 || !["ADMIN", "MEMBER"].includes(input.role)) throw new ContractError("VALIDATION_ERROR");
  const token = randomToken();
  const inviteId = randomUUID();
  await withTransaction(pool, async (client) => {
    await lockWorkspace(client, input.scopeId);
    await authorize(client, input.actorUserId, input.scopeId, input.role === "ADMIN" ? "invite_admin" : "invite_member");
    await client.query(
      `INSERT INTO invites (id, scope_id, token_hash, intended_email, role, invited_by_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + interval '7 days')`,
      [inviteId, input.scopeId, sha256(token), input.email.trim().toLowerCase(), input.role, input.actorUserId],
    );
    await audit(client, input.scopeId, input.actorUserId, "invite.create", [inviteId]);
  });
  return { inviteId, token };
}
interface InviteRow {
  id: string; scope_id: string; role: string; intended_email: string; expires_at: Date; workspace_name: string;
  invited_by_user_id: string; revoked_at: Date | null; accepted_at: Date | null; lifecycle: string;
}
async function loadInvite(client: pg.PoolClient, token: string, lock = false): Promise<InviteRow> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ContractError("INVITE_INVALID");
  if (lock) {
    const lookup = await client.query<{ scope_id: string }>("SELECT scope_id FROM invites WHERE token_hash = $1", [sha256(token)]);
    if (!lookup.rows[0]) throw new ContractError("INVITE_INVALID");
    await lockWorkspace(client, lookup.rows[0].scope_id);
  }
  const select = `SELECT invites.*, scopes.workspace_name, scopes.lifecycle FROM invites JOIN scopes ON scopes.id = invites.scope_id WHERE invites.token_hash = $1`;
  const result = await client.query<InviteRow>(select, [sha256(token)]);
  const invite = result.rows[0];
  validateInvite(invite);
  try {
    // Lock the inviter before locking an invite row. User-deactivation triggers
    // revoke invites while holding the user row; this order avoids inversion.
    await authorize(client, invite!.invited_by_user_id, invite!.scope_id, invite!.role === "ADMIN" ? "invite_admin" : "invite_member");
  } catch (error) {
    if (error instanceof ContractError) throw new ContractError("INVITE_INVALID");
    throw error;
  }
  if (lock) {
    const locked = await client.query<InviteRow>(`${select} FOR UPDATE OF invites`, [sha256(token)]);
    validateInvite(locked.rows[0]);
    return locked.rows[0]!;
  }
  return invite!;
}
function validateInvite(invite: InviteRow | undefined): void {
  if (!invite || invite.lifecycle !== "ACTIVE" || invite.revoked_at || invite.accepted_at || invite.expires_at.getTime() <= Date.now()) throw new ContractError("INVITE_INVALID");
}
async function revokeActorInvites(client: pg.PoolClient, scopeId: string, userId: string, adminOnly = false): Promise<void> {
  await client.query(`UPDATE invites SET revoked_at = clock_timestamp()
    WHERE scope_id = $1 AND invited_by_user_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      AND ($3::boolean = false OR role = 'ADMIN')`, [scopeId, userId, adminOnly]);
}

export async function previewInvite(client: pg.PoolClient, token: string): Promise<{ workspaceName: string; role: string; expiresAt: Date }> {
  const invite = await loadInvite(client, token);
  return { workspaceName: invite.workspace_name, role: invite.role, expiresAt: invite.expires_at };
}
export async function acceptInvite(pool: pg.Pool, input: { token: string; userId: string; email?: string }): Promise<{ scopeId: string; role: string }> {
  return withTransaction(pool, async (client) => {
    const invite = await loadInvite(client, input.token, true);
    const user = await activeUser(client, input.userId);
    if (invite.intended_email !== user.email.toLowerCase()) throw new ContractError("FORBIDDEN_SCOPE");
    await client.query(
      `INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')
       ON CONFLICT (scope_id, user_id) DO UPDATE
       SET role = CASE WHEN memberships.status = 'ACTIVE' AND memberships.role IN ('OWNER', 'ADMIN') THEN memberships.role ELSE EXCLUDED.role END,
           status = 'ACTIVE', changed_at = clock_timestamp()`, [invite.scope_id, input.userId, invite.role],
    );
    await client.query("UPDATE invites SET accepted_at = clock_timestamp(), accepted_by_user_id = $2 WHERE id = $1", [invite.id, input.userId]);
    const membership = await client.query<{ role: string }>("SELECT role FROM memberships WHERE scope_id = $1 AND user_id = $2 AND status = 'ACTIVE'", [invite.scope_id, input.userId]);
    await audit(client, invite.scope_id, input.userId, "invite.accept", [invite.id]);
    return { scopeId: invite.scope_id, role: membership.rows[0]!.role };
  });
}
export async function revokeInvite(pool: pg.Pool, input: { actorUserId: string; scopeId: string; inviteId: string }): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockWorkspace(client, input.scopeId);
    // Permission first: an outsider or member gets the same refusal whether or not the invitation exists.
    await authorize(client, input.actorUserId, input.scopeId, "invite_member");
    const target = await client.query<{ role: string }>("SELECT role FROM invites WHERE id = $1 AND scope_id = $2", [input.inviteId, input.scopeId]);
    if (!target.rows[0]) throw new ContractError("INVITE_INVALID");
    await authorize(client, input.actorUserId, input.scopeId, target.rows[0].role === "ADMIN" ? "invite_admin" : "invite_member");
    const result = await client.query("UPDATE invites SET revoked_at = clock_timestamp() WHERE id = $1 AND scope_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL", [input.inviteId, input.scopeId]);
    if (result.rowCount !== 1) throw new ContractError("INVITE_INVALID");
    await audit(client, input.scopeId, input.actorUserId, "invite.revoke", [input.inviteId]);
  });
}
export async function removeMember(pool: pg.Pool, input: { actorUserId: string; scopeId: string; memberUserId: string }): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockWorkspace(client, input.scopeId);
    const actor = await authorize(client, input.actorUserId, input.scopeId, "remove_member");
    const target = await client.query<{ role: string }>("SELECT role FROM memberships WHERE scope_id = $1 AND user_id = $2 AND status = 'ACTIVE'", [input.scopeId, input.memberUserId]);
    const role = target.rows[0]?.role;
    if (!role) throw new ContractError("FORBIDDEN_SCOPE");
    if (role === "OWNER" || (actor.role === "ADMIN" && role !== "MEMBER")) throw new ContractError("INSUFFICIENT_ROLE");
    await client.query("UPDATE memberships SET status = 'REMOVED', changed_at = clock_timestamp() WHERE scope_id = $1 AND user_id = $2", [input.scopeId, input.memberUserId]);
    await revokeActorInvites(client, input.scopeId, input.memberUserId);
    await audit(client, input.scopeId, input.actorUserId, "member.remove", [input.memberUserId]);
  });
}
export async function leaveWorkspace(pool: pg.Pool, input: { userId: string; scopeId: string }): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockWorkspace(client, input.scopeId);
    const actor = await authorize(client, input.userId, input.scopeId, "leave");
    if (actor.role === "OWNER") {
      const others = await client.query("SELECT 1 FROM memberships WHERE scope_id = $1 AND user_id <> $2 AND role = 'OWNER' AND status = 'ACTIVE'", [input.scopeId, input.userId]);
      if (!others.rowCount) throw new ContractError("CONFLICT");
    }
    await client.query("UPDATE memberships SET status = 'REMOVED', changed_at = clock_timestamp() WHERE scope_id = $1 AND user_id = $2 AND status = 'ACTIVE'", [input.scopeId, input.userId]);
    await revokeActorInvites(client, input.scopeId, input.userId);
    await audit(client, input.scopeId, input.userId, "member.leave", [input.userId]);
  });
}
export async function transferOwner(pool: pg.Pool, input: { actorUserId: string; scopeId: string; nextOwnerUserId: string }): Promise<void> {
  if (input.actorUserId === input.nextOwnerUserId) throw new ContractError("VALIDATION_ERROR");
  await withTransaction(pool, async (client) => {
    await lockWorkspace(client, input.scopeId);
    await authorize(client, input.actorUserId, input.scopeId, "transfer_owner");
    await activeUser(client, input.nextOwnerUserId);
    const next = await client.query("SELECT 1 FROM memberships WHERE scope_id = $1 AND user_id = $2 AND status = 'ACTIVE'", [input.scopeId, input.nextOwnerUserId]);
    if (next.rowCount !== 1) throw new ContractError("FORBIDDEN_SCOPE");
    await client.query("UPDATE memberships SET role = 'OWNER', changed_at = clock_timestamp() WHERE scope_id = $1 AND user_id = $2", [input.scopeId, input.nextOwnerUserId]);
    await client.query("UPDATE memberships SET role = 'ADMIN', changed_at = clock_timestamp() WHERE scope_id = $1 AND user_id = $2", [input.scopeId, input.actorUserId]);
    await revokeActorInvites(client, input.scopeId, input.actorUserId, true);
    await audit(client, input.scopeId, input.actorUserId, "owner.transfer", [input.nextOwnerUserId]);
  });
}
export async function listAuthorizedScopes(client: pg.PoolClient, userId: string): Promise<Array<{ scopeId: string; kind: string; name: string; role: ActorAccess["role"] }>> {
  await activeUser(client, userId);
  const result = await client.query<{ scope_id: string; kind: string; name: string; role: ActorAccess["role"] }>(
    `SELECT id AS scope_id, kind, 'Personal' AS name, 'PERSONAL_OWNER' AS role FROM scopes WHERE personal_owner_user_id = $1 AND lifecycle = 'ACTIVE'
     UNION ALL SELECT scopes.id, scopes.kind, scopes.workspace_name, memberships.role::text
     FROM memberships JOIN scopes ON scopes.id = memberships.scope_id
     WHERE memberships.user_id = $1 AND memberships.status = 'ACTIVE' AND scopes.lifecycle = 'ACTIVE' ORDER BY kind, name, scope_id`, [userId],
  );
  return result.rows.map((row) => ({ scopeId: row.scope_id, kind: row.kind, name: row.name, role: row.role }));
}
export class NotFoundError extends Error { constructor() { super("not found"); this.name = "NotFoundError"; } }
export async function requireScopedPost(client: pg.PoolClient, scopeId: string, postId: string): Promise<void> {
  const result = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2", [postId, scopeId]);
  if (result.rowCount !== 1) throw new NotFoundError();
}
export function accessCode(error: unknown): ApiErrorCode { return error instanceof ContractError ? error.code : "FORBIDDEN_SCOPE"; }
