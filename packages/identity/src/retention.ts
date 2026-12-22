import type pg from "pg";
import { withTransaction } from "@ca/database";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Days a finished helper record is kept. Counts, posts and reports are not here: they stay until their scope is erased. */
export const RETENTION_DAYS = Object.freeze({ attempts: 1, capturedAnswers: 1, sessions: 30, invites: 30, importRows: 30 });

export interface SweepResult { ran: boolean; removed: Record<string, number> }

/**
 * Removes helper records that have served their purpose: used or expired sign-in and connection attempts, ended
 * sessions, finished invitations (they hold an address), unconfirmed import previews, the raw rows of committed imports
 * (the readings are stored separately), and provider answers left by failed runs. Safe to run from several workers.
 */
export async function sweepExpired(pool: pg.Pool, now = new Date()): Promise<SweepResult> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
  return withTransaction(pool, async (client) => {
    const locked = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended('irl.retention', 0)) AS locked");
    if (!locked.rows[0]!.locked) return { ran: false, removed: {} };
    const removed: Record<string, number> = {};
    const step = async (name: string, sql: string, at: Date) => { removed[name] = (await client.query(sql, [at])).rowCount ?? 0; };
    await step("loginAttempts", "DELETE FROM login_attempts WHERE expires_at < $1", before(RETENTION_DAYS.attempts));
    await step("connectionAttempts", "DELETE FROM oauth_attempts WHERE expires_at < $1", before(RETENTION_DAYS.attempts));
    await step("erasureConfirmations", "DELETE FROM erasure_confirmations WHERE expires_at < $1", now);
    await step("sessions", "DELETE FROM sessions WHERE LEAST(absolute_expires_at, idle_expires_at, COALESCE(revoked_at, absolute_expires_at)) < $1", before(RETENTION_DAYS.sessions));
    await step("invites", "DELETE FROM invites WHERE LEAST(expires_at, COALESCE(revoked_at, expires_at), COALESCE(accepted_at, expires_at)) < $1", before(RETENTION_DAYS.invites));
    await step("importPreviews", "DELETE FROM import_batches WHERE state = 'PREVIEWED' AND expires_at < $1", now);
    await step("importRows", "UPDATE import_batches SET rows = '[]' WHERE state = 'COMMITTED' AND committed_at < $1 AND rows <> '[]'", before(RETENTION_DAYS.importRows));
    await step("capturedAnswers", "UPDATE collection_runs SET checkpoints = checkpoints - 'captured' WHERE state IN ('SUCCEEDED', 'FAILED') AND finished_at < $1 AND checkpoints ? 'captured'", before(RETENTION_DAYS.capturedAnswers));
    return { ran: true, removed };
  });
}

/** Runs the sweep now and every `intervalMs`. A failed sweep is reported and tried again next time. */
export function startRetentionSweeper(options: { pool: pg.Pool; intervalMs: number; onError: (error: unknown) => void }): { stop(): Promise<void> } {
  let running: Promise<unknown> = Promise.resolve();
  const sweep = () => { running = sweepExpired(options.pool).catch(options.onError); };
  sweep();
  const timer = setInterval(sweep, options.intervalMs);
  return { stop: async () => { clearInterval(timer); await running; } };
}
