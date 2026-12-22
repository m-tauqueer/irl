import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { authorize, authorizeWith, COMMAND_ADMISSION_LOCK } from "./access.js";
import { PROVIDER_ADMISSION_LOCK } from "./budgets.js";

// Erasure of a whole scope (decision 0020). The deleting itself is the SQL function erase_scope, which a restore
// runs too; this file decides who may do it, and asks twice.

const CONFIRM_MS = 10 * 60 * 1000;
export type SignInOutcome = "REMOVED" | "KEPT";

export interface ErasurePreview {
  /** Proves the question was asked in this session a moment ago. Worth nothing to anyone else. */
  confirmation: string;
  expiresAt: string;
  kind: "PERSONAL" | "WORKSPACE";
  /** What the person must type. */
  phrase: string;
  removes: { accounts: number; posts: number; readings: number; reports: number; members: number };
  /** Personal only: whether the person's address and Google id go too. They stay while a workspace needs them. */
  signIn: SignInOutcome | null;
}

/** The sign-in stays while the person is in a workspace, or while the operator set a limit for them or their Personal scope. */
async function signInOutcome(client: pg.PoolClient, userId: string): Promise<SignInOutcome> {
  const needed = await client.query(
    `SELECT 1 FROM memberships JOIN scopes ON scopes.id = memberships.scope_id WHERE memberships.user_id = $1 AND memberships.status = 'ACTIVE' AND scopes.lifecycle = 'ACTIVE'
     UNION ALL SELECT 1 FROM usage_policies WHERE user_id = $1 OR scope_id = (SELECT id FROM scopes WHERE personal_owner_user_id = $1) LIMIT 1`, [userId]);
  return needed.rowCount ? "KEPT" : "REMOVED";
}

/** Shows what would go and opens a ten-minute, single-use confirmation. Nothing is removed. */
export async function beginErasure(pool: pg.Pool, input: { actorUserId: string; sessionId: string; scopeId: string; now?: Date }): Promise<ErasurePreview> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    const actor = await authorize(client, input.actorUserId, input.scopeId, "erase_scope");
    const found = await client.query<{ kind: ErasurePreview["kind"]; phrase: string; accounts: number; posts: number; readings: number; reports: number; members: number }>(
      `SELECT kind, COALESCE(workspace_name, 'Personal') AS phrase,
              (SELECT count(*)::int FROM scope_accounts WHERE scope_id = scopes.id) AS accounts, (SELECT count(*)::int FROM posts WHERE scope_id = scopes.id) AS posts,
              ((SELECT count(*) FROM post_snapshots WHERE scope_id = scopes.id) + (SELECT count(*) FROM account_snapshots WHERE scope_id = scopes.id))::int AS readings,
              (SELECT count(*)::int FROM analysis_reports WHERE scope_id = scopes.id) AS reports, (SELECT count(*)::int FROM memberships WHERE scope_id = scopes.id AND status = 'ACTIVE') AS members
       FROM scopes WHERE id = $1`, [input.scopeId]);
    const { kind, phrase, ...removes } = found.rows[0]!;
    const confirmation = randomUUID();
    const expiresAt = new Date(now.getTime() + CONFIRM_MS);
    await client.query("DELETE FROM erasure_confirmations WHERE scope_id = $1 AND actor_user_id = $2", [input.scopeId, input.actorUserId]);
    await client.query("INSERT INTO erasure_confirmations (id, scope_id, actor_user_id, session_id, expires_at) VALUES ($1, $2, $3, $4, $5)", [confirmation, input.scopeId, input.actorUserId, input.sessionId, expiresAt]);
    return { confirmation, expiresAt: expiresAt.toISOString(), kind, phrase, removes, signIn: actor.role === "PERSONAL_OWNER" ? await signInOutcome(client, input.actorUserId) : null };
  });
}

export interface Erased {
  kind: "PERSONAL" | "WORKSPACE";
  signIn: SignInOutcome | null;
  /** The ids kept as tombstones, for the log line that lets an operator complete the list after losing a disk. */
  tombstones: Array<{ kind: "PERSONAL" | "WORKSPACE" | "SIGN_IN"; id: string }>;
}

/**
 * Erases a scope in one transaction: all of it, or nothing. Needs the scope's owner, a confirmation opened in the same
 * session within ten minutes, and the scope's name typed out. The audit record keeps the opaque scope id and who did
 * it; a person whose sign-in goes too is not named.
 */
export async function eraseScope(pool: pg.Pool, input: { actorUserId: string; sessionId: string; scopeId: string; confirmation: string; phrase: string; now?: Date; /** How long to wait for work already running in the scope. */ waitMs?: number }): Promise<Erased> {
  // Committed first, so every new request in the scope is refused. Otherwise steady readers, who share the scope's
  // row, could keep the erasure waiting for ever.
  await withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "erase_scope");
    await requireConfirmation(client, input);
    await client.query("UPDATE erasure_confirmations SET started_at = clock_timestamp() WHERE id = $1", [input.confirmation]);
  });
  try {
    for (let attempt = 1; ; attempt += 1) {
      try { return await eraseOnce(pool, input); }
      catch (error) {
        const { code } = error as { code?: string };
        // Work that took longer than the wait below still holds the scope. Nothing was erased.
        if (code === "55P03") throw new ContractError("SERVICE_UNAVAILABLE");
        // Another writer held one of the scope's rows while waiting for the scope. PostgreSQL ended one of the two.
        if (code !== "40P01" || attempt >= 5) throw error;
      }
    }
  } catch (error) {
    await pool.query("UPDATE erasure_confirmations SET started_at = NULL WHERE id = $1", [input.confirmation]).catch(() => undefined);
    throw error;
  }
}

async function requireConfirmation(client: pg.PoolClient, input: Parameters<typeof eraseScope>[1]): Promise<{ kind: Erased["kind"] }> {
  const asked = await client.query("SELECT 1 FROM erasure_confirmations WHERE id = $1 AND scope_id = $2 AND actor_user_id = $3 AND session_id = $4 AND expires_at > $5",
    [input.confirmation, input.scopeId, input.actorUserId, input.sessionId, input.now ?? new Date()]);
  if (asked.rowCount !== 1) throw new ContractError("CONFLICT");
  const scope = await client.query<{ kind: Erased["kind"]; phrase: string }>("SELECT kind, COALESCE(workspace_name, 'Personal') AS phrase FROM scopes WHERE id = $1", [input.scopeId]);
  if (input.phrase.trim() !== scope.rows[0]!.phrase.trim()) throw new ContractError("VALIDATION_ERROR");
  return scope.rows[0]!;
}

async function eraseOnce(pool: pg.Pool, input: Parameters<typeof eraseScope>[1]): Promise<Erased> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [String(input.waitMs ?? 30_000)]);
    // The same order as every admission, so usage cannot be reserved while it is being added up.
    for (const lock of [COMMAND_ADMISSION_LOCK, PROVIDER_ADMISSION_LOCK]) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lock]);
    await client.query("SELECT 1 FROM scopes WHERE id = $1 FOR UPDATE", [input.scopeId]);
    await authorizeWith(client, input.actorUserId, input.scopeId, "erase_scope", undefined, true);
    const { kind } = await requireConfirmation(client, input);
    const tombstones: Erased["tombstones"] = [{ kind, id: input.scopeId }];
    let signIn: SignInOutcome | null = null;
    if (kind === "PERSONAL") {
      // Joining a workspace holds this row too, so the answer cannot change before the commit.
      await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [input.actorUserId]);
      signIn = await signInOutcome(client, input.actorUserId);
    }
    await client.query("SELECT erase_scope($1, $2)", [input.scopeId, now]);
    if (signIn === "REMOVED") {
      await client.query("SELECT erase_sign_in($1, $2)", [input.actorUserId, now]);
      tombstones.push({ kind: "SIGN_IN", id: input.actorUserId });
    } else if (signIn === "KEPT") {
      // Everyone who can sign in has a Personal scope. This one is new, empty and has another id.
      // erase_scope already made it when it had a limit to carry over.
      await client.query("INSERT INTO scopes (id, kind, personal_owner_user_id, lifecycle) VALUES ($1, 'PERSONAL', $2, 'ACTIVE') ON CONFLICT (personal_owner_user_id) DO NOTHING", [randomUUID(), input.actorUserId]);
    }
    await insertAuditEvent(client, { ...(signIn === "REMOVED" ? {} : { actorUserId: input.actorUserId }), action: "scope.erased", targetIds: [input.scopeId], operationId: randomUUID() });
    return { kind, signIn, tombstones };
  });
}
