import type pg from "pg";
import { withTransaction } from "@ca/database";
import type { ReportSubject } from "@ca/domain";
import { authorize } from "./access.js";
import { COUNTER_COLUMNS } from "./analytics-points.js";
import { inEffect } from "./in-effect.js";
import { metricSql } from "./post-readings.js";
import { loadReportEvidence } from "./report-evidence.js";

/** Why a report cannot be asked for: the same two answers a request would get. */
export type Ineligible = "COLLECTED_DATA" | "NO_EXACT_COUNT";
export interface ReportChoice { id: string; accountId: string; reason: Ineligible | null }
/** Posts offered in one list, newest first. */
export const MAX_REPORT_POSTS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether some period of this account can be explained. The server's own evidence builder answers, so the offer and the
 * refusal cannot drift apart. Two periods ending with the newest reading are tried: the longest one a report may have,
 * and its last day alone, where a change needs an earlier start that a long period would swallow.
 */
async function accountReason(client: pg.PoolClient, input: { scopeId: string; accountId: string; newest: Date | null; now: Date }): Promise<Ineligible | null> {
  const last = input.newest ?? input.now;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  for (const days of [365, 0]) {
    const subject: ReportSubject = { type: "account_period", accountId: input.accountId, from: day(last.getTime() - days * DAY_MS), to: day(last.getTime()) };
    const { result } = await loadReportEvidence(client, { scopeId: input.scopeId, subject, now: input.now });
    // Too much for one report is still something to explain: a shorter period fits.
    if (result.ok || result.reason === "TOO_LARGE") return null;
    if (result.reason === "POLICY_BLOCKED") return "COLLECTED_DATA";
  }
  return "NO_EXACT_COUNT";
}

/**
 * Accounts and posts a report can be asked for, with the reason for each that cannot. The request itself is still
 * checked in full, for the dates it names.
 */
export async function reportChoices(pool: pg.Pool, input: { actorUserId: string; scopeId: string; now?: Date }): Promise<{ accounts: ReportChoice[]; posts: Array<ReportChoice & { name: string | null; externalPostId: string | null; text: string | null }>; morePosts: number }> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const found = await client.query<{ id: string; newest: Date | null }>(
      `SELECT id, GREATEST((SELECT max(s.observed_at) FROM post_snapshots s WHERE s.account_id = scope_accounts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND ${inEffect("post_snapshots", "s")}
                              AND EXISTS (SELECT 1 FROM posts WHERE posts.id = s.post_id AND posts.deletion_state = 'ACTIVE')),
                           (SELECT max(s.observed_at) FROM account_snapshots s WHERE s.account_id = scope_accounts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND ${inEffect("account_snapshots", "s")})) AS newest
       FROM scope_accounts WHERE scope_id = $1 AND connection_status <> 'DELETING' ORDER BY created_at, id`, [input.scopeId, now]);
    const accounts: ReportChoice[] = [];
    for (const row of found.rows) accounts.push({ id: row.id, accountId: row.id, reason: await accountReason(client, { scopeId: input.scopeId, accountId: row.id, newest: row.newest, now }) });
    const blocked = new Set(accounts.filter((account) => account.reason === "COLLECTED_DATA").map((account) => account.id));
    // A post report has something to say once one of its counts is exact, reach included.
    const exact = COUNTER_COLUMNS.map((column) => `(${metricSql("s", column, "''")}) IS NOT NULL`).join(" OR ");
    const posts = await client.query<{ id: string; account_id: string; manual_dedup_key: string | null; external_post_id: string | null; text: string | null; counted: boolean; total: number }>(
      `SELECT posts.id, posts.account_id, posts.manual_dedup_key, posts.external_post_id, posts.content_metadata ->> 'text' AS text, count(*) OVER ()::int AS total,
              EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = posts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND ${inEffect("post_snapshots", "s")} AND (${exact})) AS counted
       FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id AND accounts.connection_status <> 'DELETING'
       WHERE posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' ORDER BY posts.account_id = ANY($3::uuid[]), posts.published_at DESC NULLS LAST, posts.id LIMIT ${MAX_REPORT_POSTS}`, [input.scopeId, now, [...blocked]]);
    return {
      accounts,
      posts: posts.rows.map((row) => ({ id: row.id, accountId: row.account_id, name: row.manual_dedup_key, externalPostId: row.external_post_id, text: row.text, reason: blocked.has(row.account_id) ? "COLLECTED_DATA" as const : row.counted ? null : "NO_EXACT_COUNT" as const })),
      morePosts: Math.max(0, (posts.rows[0]?.total ?? 0) - posts.rows.length),
    };
  });
}
