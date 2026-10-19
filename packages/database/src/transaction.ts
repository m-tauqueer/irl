import { randomUUID } from "node:crypto";
import type pg from "pg";
import { decodeCursor, parsePageRequest, parseScopeId } from "@ca/contracts";

export function createOperationId(): string {
  return randomUUID();
}

export async function withTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The original error is the one that matters. A failed rollback still releases below.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function insertAuditEvent(
  client: pg.PoolClient,
  event: { scopeId?: string; actorUserId?: string; workerId?: string; action: string; targetIds: string[]; operationId: string },
): Promise<void> {
  if (event.scopeId !== undefined) {
    parseScopeId(event.scopeId);
  }
  await client.query(
    `INSERT INTO audit_events (id, actor_user_id, worker_id, scope_id, action, target_ids, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      randomUUID(),
      event.actorUserId ?? null,
      event.workerId ?? null,
      event.scopeId ?? null,
      event.action,
      JSON.stringify(event.targetIds),
      JSON.stringify({ operationId: event.operationId }),
    ],
  );
}

export async function claimReservation(
  client: pg.PoolClient,
  reservation: { scopeId: string; requestIdentity: string; allowanceType: string; reservedQuantity: bigint },
): Promise<boolean> {
  const scopeId = parseScopeId(reservation.scopeId);
  const result = await client.query(
    `INSERT INTO budget_reservations (
       id, request_identity, scope_id, allowance_type, reserved_quantity, state, estimate_version
     ) VALUES ($1, $2, $3, $4, $5, 'PENDING', 1)
     ON CONFLICT (scope_id, request_identity) DO NOTHING
     RETURNING id`,
    [randomUUID(), reservation.requestIdentity, scopeId, reservation.allowanceType, reservation.reservedQuantity.toString()],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function listAuditEvents(
  client: pg.PoolClient,
  input: { scopeId: string; limit?: number; cursor?: string },
): Promise<{ ids: string[]; nextCursor: string | null }> {
  const scopeId = parseScopeId(input.scopeId);
  const page = parsePageRequest({ limit: input.limit, cursor: input.cursor });
  const params: unknown[] = [scopeId, page.limit + 1];
  let cursorSql = "";
  if (page.cursor) {
    const decoded = decodeCursor(page.cursor);
    cursorSql = "AND (created_at, id) < ($3::timestamptz, $4::uuid)";
    params.push(decoded.sort, decoded.id);
  }
  const result = await client.query<{ id: string; created_at: Date }>(
    `SELECT id, created_at FROM audit_events
     WHERE scope_id = $1 ${cursorSql}
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    params,
  );
  const hasMore = result.rows.length > page.limit;
  const rows = hasMore ? result.rows.slice(0, page.limit) : result.rows;
  const last = rows.at(-1);
  const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({ version: 1, id: last.id, sort: last.created_at.toISOString() }), "utf8").toString("base64url") : null;
  return { ids: rows.map((row) => row.id), nextCursor };
}
