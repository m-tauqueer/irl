import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ContractError } from "@ca/contracts";
import { insertAuditEvent, withTransaction } from "@ca/database";
import { CLOCK_SKEW_MS, POST_NAME_MAX, POST_TEXT_MAX, cleanPostUrl, earliestPublication, parseInstant, readPostReference, type MetricDraft } from "@ca/domain";
import { authorize } from "./access.js";
import { inEffect } from "./in-effect.js";
import { addPostReading, addReadingWithin, hashed, lockEntryAccount, postReadingKey, readingTime } from "./readings.js";

const refuse = (reason: string, more: Record<string, unknown> = {}): never => { throw new ContractError("VALIDATION_ERROR", { reason, ...more }); };

/** A publication time typed by hand: a real instant, not in the future and not before the platform existed. It may be older than the tracking cutoff, which limits collection only (decision 0028). */
function publicationTime(raw: string | null | undefined, platform: string, now: Date): Date | null {
  if (!raw) return null;
  const at = parseInstant(raw);
  if (!at) return refuse("INVALID_TIME");
  if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) return refuse("FUTURE_PUBLICATION");
  // The same allowance as for a reading: a fast clock means now, so a post published and read just now fits together.
  if (at.getTime() > now.getTime()) return now;
  if (at < earliestPublication(platform)) return refuse("BEFORE_PLATFORM", { platform, earliest: earliestPublication(platform).toISOString() });
  return at;
}
const nameTaken = (name: string) => new ContractError("CONFLICT", { reason: "NAME_TAKEN", name });
const tidy = (value: string, reason: string, max: number): string => { const text = value.trim(); return text && text.length <= max ? text : refuse(reason, { limit: max }); };

export interface ManualPostInput {
  actorUserId: string; scopeId: string; accountId: string;
  /** The person's own name for it. Without one, it comes from the link or text. */
  dedupKey?: string | null;
  /** A link to the post, or its text. */
  post?: string | null;
  publishedAt?: string | null;
  /** Names one submission. The same one sent again gives the first result instead of a name conflict. */
  entryKey?: string | null;
  /** The first reading, stored together with the post or not at all. */
  reading?: { observedAt: string; observationKey: string; metrics: MetricDraft[] } | null;
  now?: Date;
}

export async function createManualPost(pool: pg.Pool, input: ManualPostInput): Promise<{ postId: string; snapshotId: string | null }> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
    const { platform } = await lockEntryAccount(client, input.scopeId, input.accountId);
    const now = input.now ?? new Date();
    const reference = input.post ? readPostReference(input.post) : null;
    const name = input.dedupKey ? tidy(input.dedupKey, "NAME_TOO_LONG", POST_NAME_MAX) : reference?.name ?? refuse("POST_MISSING");
    // The key covers what was asked, so a changed form is a new submission even under an old name.
    const entryKey = input.entryKey ? hashed(["post", input.scopeId, input.accountId, input.entryKey, name, reference?.url ?? null, reference?.text ?? null, input.publishedAt ?? null, input.reading?.metrics ?? null]) : null;
    const before = entryKey === null ? undefined : (await client.query<{ id: string }>("SELECT id FROM posts WHERE entry_key = $1 AND account_id = $2 AND scope_id = $3 AND deletion_state = 'ACTIVE'", [entryKey, input.accountId, input.scopeId])).rows[0];
    if (before) {
      const first = input.reading ? await client.query<{ id: string }>("SELECT id FROM post_snapshots WHERE observation_key = $1 AND post_id = $2 AND scope_id = $3", [postReadingKey(input.scopeId, input.accountId, before.id, input.reading.observationKey), before.id, input.scopeId]) : null;
      return { postId: before.id, snapshotId: first?.rows[0]?.id ?? null };
    }
    const publishedAt = publicationTime(input.publishedAt, platform, now);
    const postId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, canonical_url, content_metadata, published_at, discovered_at, metadata_source, entry_key)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, clock_timestamp(), 'MANUAL', $8)
       ON CONFLICT DO NOTHING`,
      [postId, input.scopeId, input.accountId, name, reference?.url ?? null, JSON.stringify(reference?.text ? { text: reference.text } : {}), publishedAt, entryKey],
    );
    if (inserted.rowCount !== 1) throw nameTaken(name);
    if (!input.reading) return { postId, snapshotId: null };
    const { snapshotId } = await addReadingWithin(client, {
      actorUserId: input.actorUserId, scopeId: input.scopeId, post: { id: postId, accountId: input.accountId, platform, publishedAt }, at: readingTime(input.reading.observedAt, now), collectedAt: now,
      observationKey: input.reading.observationKey, metrics: input.reading.metrics,
    });
    return { postId, snapshotId };
  });
}

/** A post typed in by hand that no platform has taken over. Its name, link, text and time are the person's to change. */
async function handMadePost(client: pg.PoolClient, input: { actorUserId: string; scopeId: string; postId: string }) {
  await authorize(client, input.actorUserId, input.scopeId, "import_metrics");
  const owner = await client.query<{ account_id: string }>("SELECT account_id FROM posts WHERE id = $1 AND scope_id = $2", [input.postId, input.scopeId]);
  if (!owner.rows[0]) throw new ContractError("NOT_FOUND");
  const { platform } = await lockEntryAccount(client, input.scopeId, owner.rows[0].account_id);
  const found = await client.query<{ deletion_state: string; published_at: Date | null; by_hand: boolean }>(
    "SELECT deletion_state, published_at, metadata_source IN ('MANUAL', 'IMPORT') AND external_post_id IS NULL AS by_hand FROM posts WHERE id = $1 AND scope_id = $2 FOR UPDATE", [input.postId, input.scopeId]);
  const post = found.rows[0]!;
  if (!post.by_hand) throw new ContractError("CONFLICT", { reason: "NOT_BY_HAND" });
  return { ...post, platform };
}

export interface PostEntryView { postId: string; accountId: string; name: string | null; url: string | null; text: string | null; publishedAt: string | null; /** It can be edited and removed here. */ byHand: boolean }

/** What a person typed about a post, for its page and its edit form. */
export async function readPostEntry(pool: pg.Pool, input: { actorUserId: string; scopeId: string; postId: string }): Promise<PostEntryView> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const found = await client.query<{ account_id: string; name: string | null; url: string | null; text: string | null; published_at: Date | null; by_hand: boolean }>(
      `SELECT posts.account_id, manual_dedup_key AS name, canonical_url AS url, content_metadata ->> 'text' AS text, published_at, metadata_source IN ('MANUAL', 'IMPORT') AND external_post_id IS NULL AS by_hand
       FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id WHERE posts.id = $1 AND posts.scope_id = $2 AND deletion_state = 'ACTIVE'`, [input.postId, input.scopeId]);
    const row = found.rows[0];
    if (!row) throw new ContractError("NOT_FOUND");
    return { postId: input.postId, accountId: row.account_id, name: row.name, url: row.url, text: row.text, publishedAt: row.published_at?.toISOString() ?? null, byHand: row.by_hand };
  });
}

export interface PostChanges { name?: string; /** Null clears it. */ url?: string | null; text?: string | null; publishedAt?: string | null }

/** Changes what is given and leaves the rest. A publication time never moves past a reading that counts. */
export async function editManualPost(pool: pg.Pool, input: { actorUserId: string; scopeId: string; postId: string; changes: PostChanges; now?: Date }): Promise<{ postId: string }> {
  const { changes, postId, scopeId } = input;
  return withTransaction(pool, async (client) => {
    const post = await handMadePost(client, input);
    if (post.deletion_state !== "ACTIVE") throw new ContractError("NOT_FOUND");
    const name = changes.name === undefined ? null : tidy(changes.name, changes.name.trim() ? "NAME_TOO_LONG" : "NAME_MISSING", POST_NAME_MAX);
    const url = changes.url ? cleanPostUrl(changes.url) : null;
    const text = changes.text?.trim() ? tidy(changes.text, "TEXT_TOO_LONG", POST_TEXT_MAX) : null;
    const publishedAt = changes.publishedAt === undefined ? post.published_at : publicationTime(changes.publishedAt, post.platform, input.now ?? new Date());
    if (publishedAt && publishedAt.getTime() !== post.published_at?.getTime()) {
      const earliest = await client.query<{ at: Date | null }>(
        `SELECT min(observed_at) AS at FROM post_snapshots s WHERE post_id = $1 AND scope_id = $2 AND ${inEffect("post_snapshots", "s")}`, [postId, scopeId]);
      const at = earliest.rows[0]!.at;
      if (at && at < publishedAt) refuse("AFTER_A_READING", { earliestReadingAt: at.toISOString() });
    }
    if (name !== null) {
      const taken = await client.query("SELECT 1 FROM posts other JOIN posts own ON own.account_id = other.account_id WHERE own.id = $1 AND other.id <> own.id AND other.manual_dedup_key = $2 AND other.deletion_state = 'ACTIVE'", [postId, name]);
      if (taken.rowCount) throw nameTaken(name);
    }
    await client.query(
      `UPDATE posts SET manual_dedup_key = COALESCE($3, manual_dedup_key), canonical_url = CASE WHEN $4 THEN $5 ELSE canonical_url END,
              content_metadata = CASE WHEN NOT $6 THEN content_metadata WHEN $7::text IS NULL THEN content_metadata - 'text' ELSE content_metadata || jsonb_build_object('text', $7::text) END, published_at = $8
       WHERE id = $1 AND scope_id = $2`,
      [postId, scopeId, name, changes.url !== undefined, url, changes.text !== undefined, text, publishedAt],
    );
    await insertAuditEvent(client, { scopeId, actorUserId: input.actorUserId, action: "post.edit", targetIds: [postId], operationId: randomUUID() });
    return { postId };
  });
}

/**
 * Takes a post typed in by hand out of every list, total and comparison, and withholds reports about it. The record
 * stays, marked as removed, until the scope is erased (decision 0020); its name can be used again. Safe to repeat.
 */
export async function removeManualPost(pool: pg.Pool, input: { actorUserId: string; scopeId: string; postId: string }): Promise<{ postId: string; removed: true }> {
  return withTransaction(pool, async (client) => {
    const post = await handMadePost(client, input);
    if (post.deletion_state === "MERGED") throw new ContractError("NOT_FOUND");
    if (post.deletion_state === "ACTIVE") {
      await client.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1 AND scope_id = $2", [input.postId, input.scopeId]);
      await insertAuditEvent(client, { scopeId: input.scopeId, actorUserId: input.actorUserId, action: "post.remove", targetIds: [input.postId], operationId: randomUUID() });
    }
    return { postId: input.postId, removed: true };
  });
}

/** One entered reading, at a stated learning time. */
export async function addManualObservation(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; accountId: string; postId: string; observedAt: string; collectedAt: string; metrics: MetricDraft[]; observationKey: string; sourceKind?: "MANUAL" | "IMPORT" },
): Promise<{ snapshotId: string; created: boolean }> {
  if (input.sourceKind !== undefined && input.sourceKind !== "MANUAL" && input.sourceKind !== "IMPORT") throw new ContractError("VALIDATION_ERROR");
  const now = parseInstant(input.collectedAt);
  if (!now) throw new ContractError("VALIDATION_ERROR");
  return addPostReading(pool, { ...input, now });
}

export async function listScopePosts(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; /** Only posts typed by hand whose platform number no file has stated. */ unmatched?: boolean },
): Promise<Array<{ postId: string; accountId: string; displayHandle: string | null; publishedAt: string | null; deletionState: string; /** The name given to a post entered by hand. */ title: string | null; /** It has the platform's own id. */ onPlatform: boolean; url: string | null }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const rows = await client.query<{ id: string; account_id: string; display_handle: string | null; published_at: Date | null; deletion_state: string; manual_dedup_key: string | null; on_platform: boolean; canonical_url: string | null }>(
      `SELECT posts.canonical_url, posts.id, posts.account_id, scope_accounts.display_handle, posts.published_at, posts.deletion_state, posts.manual_dedup_key, posts.external_post_id IS NOT NULL AS on_platform
       FROM posts JOIN scope_accounts ON scope_accounts.id = posts.account_id AND scope_accounts.scope_id = posts.scope_id
       WHERE posts.scope_id = $1 AND (NOT $2 OR (posts.deletion_state = 'ACTIVE' AND posts.external_post_id IS NULL AND posts.reported_post_id IS NULL AND posts.manual_dedup_key IS NOT NULL))
       ORDER BY posts.published_at DESC NULLS LAST, posts.discovered_at DESC
       LIMIT 50`,
      [input.scopeId, input.unmatched ?? false],
    );
    return rows.rows.map((row) => ({
      postId: row.id,
      accountId: row.account_id,
      displayHandle: row.display_handle,
      publishedAt: row.published_at?.toISOString() ?? null,
      deletionState: row.deletion_state,
      title: row.manual_dedup_key,
      onPlatform: row.on_platform,
      url: row.canonical_url,
    }));
  });
}

export async function postSeries(
  pool: pg.Pool,
  input: { actorUserId: string; scopeId: string; postId: string },
): Promise<Array<{ observedAt: string; likes: string | null; quality: string; availability: string | null; display: string | null }>> {
  return withTransaction(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    const post = await client.query("SELECT 1 FROM posts WHERE id = $1 AND scope_id = $2", [input.postId, input.scopeId]);
    if (post.rowCount !== 1) throw new ContractError("NOT_FOUND");
    const rows = await client.query<{ observed_at: Date; likes: string | null; quality: string; availability: string | null; display: string | null }>(
      `SELECT observed_at, likes::text, COALESCE(metric_metadata -> 'likes' ->> 'quality', quality::text) AS quality, metric_metadata -> 'likes' ->> 'availability' AS availability, metric_metadata -> 'likes' ->> 'display' AS display
       FROM post_snapshots WHERE post_id = $1 AND scope_id = $2
         AND ${inEffect("post_snapshots")}
       ORDER BY observed_at, collected_at, id`,
      [input.postId, input.scopeId],
    );
    return rows.rows.map((row) => ({ observedAt: row.observed_at.toISOString(), likes: row.likes, quality: row.quality, availability: row.availability, display: row.display }));
  });
}
