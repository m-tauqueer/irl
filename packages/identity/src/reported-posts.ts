import type pg from "pg";

/**
 * The platform's own list names a post of this verified account. If an uploaded file named the same number here before,
 * it is the same post, so it takes the official number and keeps its self-reported readings beside the official ones.
 * Only an official listing calls this: the number in a file is never enough by itself (decision 0027).
 */
export async function adoptReportedPost(client: pg.PoolClient, input: { scopeId: string; accountId: string; externalPostId: string }): Promise<void> {
  await client.query(
    `UPDATE posts SET external_post_id = $3
     WHERE account_id = $1 AND scope_id = $2 AND reported_post_id = $3 AND external_post_id IS NULL AND deletion_state = 'ACTIVE'
       AND NOT EXISTS (SELECT 1 FROM posts official WHERE official.account_id = $1 AND official.external_post_id = $3)`,
    [input.accountId, input.scopeId, input.externalPostId],
  );
}
