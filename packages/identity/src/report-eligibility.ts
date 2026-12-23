import type pg from "pg";
import { withTransaction } from "@ca/database";
import { permitSource } from "@ca/domain";
import { authorize } from "./access.js";
import { inEffect } from "./in-effect.js";
import { metricSql } from "./post-readings.js";
import { COUNTER_COLUMNS } from "./analytics-points.js";

/** Why a report cannot be asked for: the same two answers a request would get. */
export type Ineligible = "COLLECTED_DATA" | "NO_EXACT_COUNT";
export interface ReportChoice { id: string; accountId: string; reason: Ineligible | null }
/** Posts offered in one list, newest first. */
export const MAX_REPORT_POSTS = 200;

/**
 * Accounts and posts a report can be asked for, with the reason for each that cannot. It repeats the checks of
 * loadReportEvidence that do not depend on the chosen dates; the request itself is still checked in full.
 */
export async function reportChoices(pool: pg.Pool, input: { actorUserId: string; scopeId: string; now?: Date }): Promise<{ accounts: ReportChoice[]; posts: Array<ReportChoice & { name: string | null; externalPostId: string | null; text: string | null }>; morePosts: number }> {
  const now = input.now ?? new Date();
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const sources = await client.query<{ account_id: string; source_kind: string; trust: string }>(
      `SELECT DISTINCT account_id, source_kind, trust FROM (
         SELECT account_id, metadata_source AS source_kind, CASE WHEN metadata_source IN ('MANUAL', 'IMPORT') THEN 'SELF_REPORTED' ELSE 'API_VERIFIED' END AS trust FROM posts WHERE scope_id = $1
         UNION ALL SELECT account_id, source_kind::text, trust::text FROM post_snapshots WHERE scope_id = $1
         UNION ALL SELECT account_id, source_kind::text, trust::text FROM account_snapshots WHERE scope_id = $1
         UNION ALL SELECT account_id, 'OFFICIAL_API', 'API_VERIFIED' FROM request_attempts WHERE scope_id = $1
         UNION ALL SELECT touched.id, 'OFFICIAL_API', 'API_VERIFIED' FROM account_identity_evidence CROSS JOIN LATERAL (VALUES (account_id), (target_account_id)) touched(id) WHERE scope_id = $1 AND touched.id IS NOT NULL
       ) origin`, [input.scopeId]);
    const blocked = new Set(sources.rows.filter((row) => permitSource({ sourceKind: row.source_kind, trust: row.trust }) !== "ALLOW").map((row) => row.account_id));
    const exact = COUNTER_COLUMNS.map((column) => `(${metricSql("s", column, "''")}) IS NOT NULL`).join(" OR ");
    const accounts = await client.query<{ id: string; counted: boolean }>(
      `SELECT id, EXISTS (SELECT 1 FROM post_snapshots s WHERE s.account_id = scope_accounts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND ${inEffect("post_snapshots", "s")} AND (${exact}))
         OR (SELECT count(DISTINCT s.observed_at) FROM account_snapshots s WHERE s.account_id = scope_accounts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND s.followers IS NOT NULL AND ${inEffect("account_snapshots", "s")}) > 1 AS counted
       FROM scope_accounts WHERE scope_id = $1 AND connection_status <> 'DELETING' ORDER BY created_at, id`, [input.scopeId, now]);
    const posts = await client.query<{ id: string; account_id: string; manual_dedup_key: string | null; external_post_id: string | null; text: string | null; counted: boolean; total: number }>(
      `SELECT posts.id, posts.account_id, posts.manual_dedup_key, posts.external_post_id, posts.content_metadata ->> 'text' AS text, count(*) OVER ()::int AS total,
              EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = posts.id AND s.scope_id = $1 AND s.observed_at <= $2 AND ${inEffect("post_snapshots", "s")} AND (${exact})) AS counted
       FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id AND accounts.connection_status <> 'DELETING'
       WHERE posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' ORDER BY posts.account_id = ANY($3::uuid[]), posts.published_at DESC NULLS LAST, posts.id LIMIT ${MAX_REPORT_POSTS}`, [input.scopeId, now, [...blocked]]);
    const reason = (accountId: string, counted: boolean): Ineligible | null => blocked.has(accountId) ? "COLLECTED_DATA" : counted ? null : "NO_EXACT_COUNT";
    return {
      accounts: accounts.rows.map((row) => ({ id: row.id, accountId: row.id, reason: reason(row.id, row.counted) })),
      posts: posts.rows.map((row) => ({ id: row.id, accountId: row.account_id, name: row.manual_dedup_key, externalPostId: row.external_post_id, text: row.text, reason: reason(row.account_id, row.counted) })),
      morePosts: Math.max(0, (posts.rows[0]?.total ?? 0) - posts.rows.length),
    };
  });
}
