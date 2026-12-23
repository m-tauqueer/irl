import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { postLinkKey } from "@ca/domain";

// A post number or link that a person or a file states is a claim (decision 0027). These rules keep it apart from the
// official number, and keep one platform post on one row of an account.

export interface KnownPost {
  id: string; external: string | null; stated: string | null; url: string | null;
  publishedAt: Date | null; state: string; name: string | null;
}

/** Every post of an account with what identifies it. The caller holds the account's lock when it will write. */
export async function knownPosts(client: pg.PoolClient, scopeId: string, accountId: string): Promise<KnownPost[]> {
  const rows = await client.query<{ id: string; external: string | null; stated: string | null; url: string | null; published_at: Date | null; state: string; name: string | null }>(
    `SELECT id, external_post_id AS external, reported_post_id AS stated, canonical_url AS url, published_at, deletion_state AS state, manual_dedup_key AS name
     FROM posts WHERE scope_id = $1 AND account_id = $2 ORDER BY discovered_at, id`,
    [scopeId, accountId],
  );
  return rows.rows.map(({ published_at, ...row }) => ({ ...row, publishedAt: published_at }));
}

/**
 * Finds the row of a platform post: by official number, then by stated number, then by its link. A number or link
 * counts only while nothing stronger on that row says otherwise. A removed post still answers to its numbers, so a file
 * does not bring it back, but not to its link.
 */
export function postIndex(posts: KnownPost[]): (number: string, url: string) => { post: KnownPost; by: "official" | "stated" | "link" } | null {
  const official = new Map<string, KnownPost>(), stated = new Map<string, KnownPost>(), links = new Map<string, KnownPost>();
  const first = (map: Map<string, KnownPost>, key: string, post: KnownPost) => { if (!map.has(key)) map.set(key, post); };
  for (const post of posts) {
    const link = postLinkKey(post.url);
    if (post.external !== null) official.set(post.external, post);
    else if (post.stated !== null) stated.set(post.stated, post);
    else if (link && post.state === "ACTIVE") first(links, link, post);
  }
  return (number, url) => {
    const link = postLinkKey(url);
    const byNumber = official.get(number);
    if (byNumber) return { post: byNumber, by: "official" };
    const byStatement = stated.get(number);
    if (byStatement) return { post: byStatement, by: "stated" };
    const byLink = link ? links.get(link) : undefined;
    return byLink ? { post: byLink, by: "link" } : null;
  };
}

/** The post number of an X link, which is also the number in X's own answers. */
export const xNumberOf = (url: string | null): string | null => /^x:(\d+)$/.exec(postLinkKey(url) ?? "")?.[1] ?? null;

/**
 * Before a post gets an official number: it must not already state another one, and no other post of the account may
 * state this one. Either would put two platform posts on one row, or one platform post on two.
 */
export async function assertStatedNumbers(client: pg.PoolClient, input: { scopeId: string; accountId: string; posts: Array<{ postId: string; externalPostId: string }> }): Promise<void> {
  if (input.posts.length === 0) return;
  const known = (await knownPosts(client, input.scopeId, input.accountId)).filter((post) => post.state === "ACTIVE");
  const says = (post: KnownPost) => post.external ?? post.stated ?? xNumberOf(post.url);
  for (const declared of input.posts) {
    const own = known.find((post) => post.id === declared.postId);
    // An official number that differs is a conflict further on, as before.
    const number = own && own.external === null ? says(own) : null;
    if (number !== null && number !== declared.externalPostId) throw new ContractError("VALIDATION_ERROR", { reason: "OTHER_NUMBER_STATED", name: own?.name });
    const twin = known.find((post) => post.id !== declared.postId && post.external === null && says(post) === declared.externalPostId);
    if (twin) throw new ContractError("VALIDATION_ERROR", { reason: "NUMBER_ON_OTHER_POST", name: twin.name });
  }
}

/**
 * The platform's own list names a post of this verified account. If an uploaded file or a typed link named the same
 * number here before, it is the same post, so it takes the official number and keeps its self-reported readings beside
 * the official ones. Only an official listing calls this, and only for posts since tracking began: an older post never
 * becomes one that is collected, and so never one that costs anything.
 */
export async function adoptReportedPost(client: pg.PoolClient, input: { scopeId: string; accountId: string; externalPostId: string }): Promise<void> {
  await client.query(
    `UPDATE posts SET external_post_id = $3 WHERE id = (
       SELECT posts.id FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id
       WHERE posts.account_id = $1 AND posts.scope_id = $2 AND posts.external_post_id IS NULL AND posts.deletion_state = 'ACTIVE'
         AND (posts.published_at IS NULL OR posts.published_at >= scope_accounts.eligible_posts_since)
         AND (posts.reported_post_id = $3 OR (posts.reported_post_id IS NULL AND posts.canonical_url ~ ('^https?://([a-z0-9-]+\\.)?(x|twitter)\\.com/[^/]+/status/' || $4 || '([/?#]|$)')))
         AND NOT EXISTS (SELECT 1 FROM posts official WHERE official.account_id = $1 AND official.external_post_id = $3)
       ORDER BY posts.reported_post_id NULLS LAST, posts.discovered_at, posts.id LIMIT 1)`,
    // Only digits reach the pattern. Any other number matches no link.
    [input.accountId, input.scopeId, input.externalPostId, /^\d{1,20}$/.test(input.externalPostId) ? input.externalPostId : "none"],
  );
}
