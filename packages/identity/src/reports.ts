import type pg from "pg";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

export async function exportScopeFacts(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<{ posts: Array<{ postId: string; publishedAt: string | null; deletionState: string }>; reports: Array<{ reportId: string; state: string }> }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const posts = await client.query<{ id: string; published_at: Date | null; deletion_state: string }>("SELECT id, published_at, deletion_state FROM posts WHERE scope_id = $1 ORDER BY discovered_at", [input.scopeId]);
    const reports = await client.query<{ id: string; state: string }>("SELECT id, state FROM analysis_reports WHERE scope_id = $1 ORDER BY created_at", [input.scopeId]);
    return {
      posts: posts.rows.map((row) => ({ postId: row.id, publishedAt: row.published_at?.toISOString() ?? null, deletionState: row.deletion_state })),
      reports: reports.rows.map((row) => ({ reportId: row.id, state: row.state })),
    };
  });
}

export async function listScopeReports(pool: pg.Pool, input: { actorUserId: string; scopeId: string }): Promise<Array<{ reportId: string; state: string; title: string | null; asOf: string; knowledgeCutoffAt: string; provider: string | null; model: string | null }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; state: string; validated_output: { title?: string } | null; as_of: Date; knowledge_cutoff_at: Date; provider: string | null; model: string | null }>(
      "SELECT id, state, validated_output, as_of, knowledge_cutoff_at, provider, model FROM analysis_reports WHERE scope_id = $1 ORDER BY created_at DESC LIMIT 20",
      [input.scopeId],
    );
    return rows.rows.map((row) => ({ reportId: row.id, state: row.state, title: row.validated_output?.title ?? null, asOf: row.as_of.toISOString(), knowledgeCutoffAt: row.knowledge_cutoff_at.toISOString(), provider: row.provider, model: row.model }));
  });
}
