import type pg from "pg";
import { ContractError, SchemaError, encodeCursor, parsePageRequest, supportsMetric } from "@ca/contracts";
import { ANALYTICS_ALGORITHM, ANALYTICS_FORMULAS, ANALYTICS_SCHEMA, roundFact } from "@ca/domain";
import { authorize } from "./access.js";
import { POST_METRICS, exactMetric, metricReason, type PostMetric } from "./analytics-points.js";
import { MAX_OVERVIEW_POSTS, accountsIn, assertAnalyticsRange, boundedRead, cursorInstant, cursorParts, displayOf, prefixed, rowFrom } from "./overview.js";
import { EFFECTIVE, completeRateSql, metricSql, postRates, postReadings, readingLaterals } from "./post-readings.js";

/** Posts without a publication time returned beside a page (the total is always given). */
export const MAX_UNDATED_POSTS = 20;
export const MAX_SEARCH_LENGTH = 200;

export type PostSort = "published" | "engagement_rate" | PostMetric | `growth.${PostMetric}`;
export const POST_SORTS: readonly PostSort[] = ["published", ...POST_METRICS, "engagement_rate", ...POST_METRICS.map((metric) => `growth.${metric}` as const)];
export type SortOrder = "desc" | "asc";
export function parsePostSort(value: unknown): PostSort {
  const found = POST_SORTS.find((sort) => sort === value);
  if (!found) throw new ContractError("VALIDATION_ERROR");
  return found;
}

export interface PostListInput {
  actorUserId: string; scopeId: string; from: Date; to: Date; knowledgeCutoffAt: Date;
  accountId?: string | null; platform?: string | null; search?: string | null; sort?: PostSort; order?: SortOrder; limit?: number; cursor?: string;
}

/**
 * PostgreSQL lowercases both sides, because its rules and JavaScript's differ for some letters (İ, Σ).
 * A pasted link matches however it was copied: without its scheme, "www.", query or trailing slash.
 */
export function searchNeedle(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (text === "") return null;
  if (text.length > MAX_SEARCH_LENGTH) throw new ContractError("VALIDATION_ERROR");
  return /^(https?:\/\/|www\.)/i.test(text) ? text.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[?#].*$/, "").replace(/\/+$/, "") || null : text;
}

/** The post's name, text, link or platform id contains the needle. strpos has no wildcards, so % and _ are plain text. */
const MATCHES = (needle: string) => `(${needle}::text IS NULL OR strpos(lower(concat_ws(E'\\n', posts.manual_dedup_key, posts.canonical_url, posts.external_post_id, posts.content_metadata ->> 'text')), lower(${needle})) > 0
  OR (posts.external_post_id IS NOT NULL AND length(posts.external_post_id) >= 5 AND strpos(${needle}, posts.external_post_id) > 0))`;

interface Key { value: string | null; publishedAt: Date; id: string }
const NUMBER = /^-?\d{1,60}(\.\d{1,40})?$/;
function decodeKey(cursor: string, sort: PostSort, order: SortOrder): Key {
  const { id, parts } = cursorParts(cursor, "posts");
  // A cursor is a place in one ordering; in another ordering it would skip or repeat posts.
  if (parts.length !== 4 || parts[0] !== sort || parts[1] !== order) throw new SchemaError();
  const value = parts[2] === "" ? null : parts[2]!;
  if (value !== null && (sort === "published" || !NUMBER.test(value))) throw new SchemaError();
  return { value, publishedAt: cursorInstant(parts[3]), id };
}

/** SQL for the value a page is ordered by, with the joins that find it. Missing stays NULL. */
function sortKey(sort: PostSort): { value: string; joins: string } | null {
  if (sort === "published") return null;
  const bounds = { scope: "$1", asOf: "$3", cutoff: "$4" };
  if (sort === "engagement_rate") return {
    // Rounded to a fixed scale, so equal ratios compare equal and the cursor holds exactly what was compared.
    value: "round(rate.numerator / NULLIF(rate.denominator, 0), 20)",
    joins: `LEFT JOIN LATERAL (SELECT (${metricSql("s", "core_engagements", "matching.platform")}) AS numerator, (${metricSql("s", "impressions", "matching.platform")}) AS denominator FROM post_snapshots s
      WHERE s.post_id = matching.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$4")} AND ${completeRateSql("s", "matching.platform")} ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1) rate ON true`,
  };
  const growth = sort.startsWith("growth.");
  const metric = (growth ? sort.slice("growth.".length) : sort) as PostMetric;
  return { value: growth ? "last_reading.value - first_reading.value" : "last_reading.value", joins: readingLaterals(metric, bounds, "matching", growth) };
}

/**
 * Keyset page of posts published in [from, to], ordered by publication time, a metric's latest exact value, engagement
 * rate or growth since first reading. Missing values come last in both directions and are never read as 0; ties go
 * newest first, then by id. A client paging through results sends the same query and knowledgeCutoffAt with each cursor.
 */
export async function listPostFacts(pool: pg.Pool, input: PostListInput) {
  assertAnalyticsRange(input.from, input.to);
  const sort = input.sort ?? "published", order = input.order ?? "desc";
  const needle = searchNeedle(input.search);
  let limit: number;
  let after: Key | null = null;
  try {
    const page = parsePageRequest({ ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
    limit = page.limit;
    if (page.cursor) after = decodeKey(page.cursor, sort, order);
  } catch {
    throw new ContractError("VALIDATION_ERROR");
  }
  return boundedRead(pool, async (client) => {
    await authorize(client, input.actorUserId, input.scopeId, "read");
    await accountsIn(client, input.scopeId, input.accountId ?? null);
    const key = sortKey(sort);
    const direction = order === "asc" ? { word: "ASC", past: ">" } : { word: "DESC", past: "<" };
    const filters = `posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' AND posts.published_at >= $2 AND posts.published_at <= $3
           AND posts.discovered_at <= $4 AND ($5::uuid IS NULL OR posts.account_id = $5) AND ($6::text IS NULL OR accounts.platform = $6) AND ${MATCHES("$7")}`;
    const columns = "posts.id, posts.account_id, posts.published_at, posts.external_post_id, posts.manual_dedup_key, posts.canonical_url, posts.content_metadata ->> 'text' AS text, accounts.platform";
    const source = "FROM posts JOIN scope_accounts accounts ON accounts.id = posts.account_id AND accounts.scope_id = posts.scope_id";
    const values: unknown[] = [input.scopeId, input.from, input.to, input.knowledgeCutoffAt, input.accountId ?? null, input.platform ?? null, needle];
    if (key) {
      // A value has to be found for every post in the range before the first page is known, so the range is bounded.
      const size = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM (SELECT 1 ${source} WHERE ${filters} LIMIT ${MAX_OVERVIEW_POSTS + 1}) bounded`, values);
      if (size.rows[0]!.count > MAX_OVERVIEW_POSTS) throw new ContractError("VALIDATION_ERROR");
    }
    const page = key
      ? `matching AS MATERIALIZED (SELECT ${columns} ${source} WHERE ${filters}), ranked AS (SELECT matching.*, ${key.value} AS sort_value FROM matching ${key.joins}),
         page AS (SELECT * FROM ranked WHERE $8::timestamptz IS NULL
             OR ($10::numeric IS NOT NULL AND (sort_value ${direction.past} $10 OR sort_value IS NULL OR (sort_value = $10 AND (published_at, id) < ($8, $9::uuid))))
             OR ($10::numeric IS NULL AND sort_value IS NULL AND (published_at, id) < ($8, $9::uuid))
           ORDER BY sort_value ${direction.word} NULLS LAST, published_at DESC, id DESC LIMIT $11)`
      : `page AS (SELECT ${columns}, NULL::numeric AS sort_value ${source} WHERE ${filters} AND $10::numeric IS NULL
             AND ($8::timestamptz IS NULL OR (posts.published_at, posts.id) ${direction.past} ($8::timestamptz, $9::uuid))
           ORDER BY posts.published_at ${direction.word}, posts.id ${direction.word} LIMIT $11)`;
    const found = await client.query<Record<string, unknown>>(
      `WITH ${page}
       SELECT page.id AS post_id, page.account_id, page.published_at, page.external_post_id, page.manual_dedup_key, page.canonical_url, page.text, page.platform, page.sort_value::text AS sort_value, ${prefixed("latest")}
       FROM page
       LEFT JOIN LATERAL (
         SELECT * FROM post_snapshots s WHERE s.post_id = page.id AND s.scope_id = $1 AND ${EFFECTIVE("s", "$3", "$4")}
         ORDER BY s.observed_at DESC, s.collected_at DESC, s.id DESC LIMIT 1
       ) latest ON true
       ORDER BY ${key ? `page.sort_value ${direction.word} NULLS LAST, page.published_at DESC, page.id DESC` : `page.published_at ${direction.word}, page.id ${direction.word}`}`,
      [...values, after?.publishedAt ?? null, after?.id ?? null, after?.value ?? null, limit + 1],
    );
    const shown = found.rows.slice(0, limit);
    const boundary = { scopeId: input.scopeId, posts: shown.map((record) => ({ postId: record.post_id as string, platform: record.platform as string })), asOf: input.to, knowledgeCutoffAt: input.knowledgeCutoffAt };
    const readings = new Map<PostMetric, Awaited<ReturnType<typeof postReadings>>>();
    for (const metric of POST_METRICS) readings.set(metric, await postReadings(client, { ...boundary, posts: boundary.posts.filter((post) => supportsMetric(post.platform, metric)), metric, withFirst: true }));
    const rates = await postRates(client, boundary);
    const items = shown.map((record) => {
      const postId = record.post_id as string, platform = record.platform as string;
      const latest = rowFrom(record, "latest");
      const reading = (metric: PostMetric) => readings.get(metric)!.get(postId);
      const rate = rates.get(postId);
      const each = <T>(read: (metric: PostMetric) => T) => Object.fromEntries(POST_METRICS.map((metric) => [metric, read(metric)])) as Record<PostMetric, T>;
      return {
        postId,
        accountId: record.account_id as string,
        platform,
        externalPostId: record.external_post_id as string | null,
        manualKey: record.manual_dedup_key as string | null,
        url: record.canonical_url as string | null,
        text: record.text as string | null,
        publishedAt: (record.published_at as Date).toISOString(),
        latestObservation: latest ? { snapshotId: latest.id, observedAt: latest.observed_at.toISOString(), source: { trust: latest.trust, sourceKind: latest.source_kind, sourceVersion: `${latest.source_version}:${latest.metric_schema_version}` } } : null,
        // The latest exact value. When the newest reading has none, its approximate text is kept beside the older value.
        metrics: each((metric) => {
          const value = reading(metric)?.last.value ?? null;
          return { value, reason: value !== null ? null : latest ? metricReason(latest, metric, platform) : "NO_OBSERVATION", display: displayOf(latest, metric) };
        }),
        /** Observation time of each value that is older than the newest reading. */
        olderReadings: Object.fromEntries(POST_METRICS.flatMap((metric) => {
          const used = reading(metric)?.last;
          return used && latest && exactMetric(latest, metric, platform) === null ? [[metric, used.observedAt.toISOString()]] : [];
        })) as Partial<Record<PostMetric, string>>,
        engagementRate: rate && rate.denominator !== "0"
          ? { percent: roundFact(100 * Number(rate.numerator) / Number(rate.denominator)), reason: null, numerator: rate.numerator, denominator: rate.denominator, observedAt: rate.observedAt.toISOString() }
          : { percent: null, reason: rate ? "ZERO_DENOMINATOR" : !latest ? "NO_OBSERVATION" : exactMetric(latest, "core_engagements", platform) === null ? metricReason(latest, "core_engagements", platform) : `DENOMINATOR_${metricReason(latest, "impressions", platform)}`, numerator: null, denominator: null, observedAt: null },
        /** Latest minus first exact value from one source; null with one reading. */
        growthSinceFirst: each((metric) => {
          const used = reading(metric);
          return used?.first
            ? { change: (BigInt(used.last.value) - BigInt(used.first.value)).toString(), reason: null, firstObservedAt: used.first.observedAt.toISOString(), lastObservedAt: used.last.observedAt.toISOString() }
            : { change: null, reason: !used ? "NO_EXACT_OBSERVATION" : used.otherSourceBefore ? "INCOMPATIBLE_SOURCE" : "ONE_READING", firstObservedAt: null, lastObservedAt: used?.last.observedAt.toISOString() ?? null };
        }),
      };
    });
    const last = shown.at(-1);
    // Posts without a publication time belong to no range; they are listed apart instead of being dropped.
    const undated = await client.query<{ id: string; account_id: string; external_post_id: string | null; manual_dedup_key: string | null; text: string | null; total: number }>(
      `SELECT posts.id, posts.account_id, posts.external_post_id, posts.manual_dedup_key, posts.content_metadata ->> 'text' AS text, count(*) OVER ()::int AS total ${source}
       WHERE posts.scope_id = $1 AND posts.deletion_state = 'ACTIVE' AND posts.published_at IS NULL AND posts.discovered_at <= $2 AND ($3::uuid IS NULL OR posts.account_id = $3)
         AND ($4::text IS NULL OR accounts.platform = $4) AND ${MATCHES("$5")}
       ORDER BY posts.discovered_at DESC, posts.id LIMIT ${MAX_UNDATED_POSTS}`,
      [input.scopeId, input.knowledgeCutoffAt, input.accountId ?? null, input.platform ?? null, needle],
    );
    return {
      schemaVersion: ANALYTICS_SCHEMA,
      algorithmVersion: ANALYTICS_ALGORITHM,
      scopeId: input.scopeId,
      accountId: input.accountId ?? null,
      platform: input.platform ?? null,
      search: needle,
      sort,
      order,
      window: { from: input.from.toISOString(), to: input.to.toISOString() },
      knowledgeCutoffAt: input.knowledgeCutoffAt.toISOString(),
      items,
      undated: { total: undated.rows[0]?.total ?? 0, items: undated.rows.map((row) => ({ postId: row.id, accountId: row.account_id, externalPostId: row.external_post_id, manualKey: row.manual_dedup_key, text: row.text })) },
      nextCursor: found.rows.length > limit && last ? encodeCursor({ version: 1, id: last.post_id as string, sort: ["posts", sort, order, (last.sort_value as string | null) ?? "", (last.published_at as Date).toISOString()].join("|") }) : null,
      formula: ANALYTICS_FORMULAS,
      score: null,
      projection: null,
    };
  });
}
