import type pg from "pg";
import { withTransaction } from "@ca/database";
import { authorize } from "./access.js";

export const EXPORT_FORMAT = "irl-scope-export-v3";
const PAGE = 1000;

interface Section { name: string; /** Owners, admins and the Personal owner only. */ managers?: boolean; /** What an ordinary member sees of a section. */ membersSee?: string; key: string; from: string; row: string }
// Every value is taken from a named column, so a new column (a secret, for example) never appears here by itself.
const SECTIONS: Section[] = [
  { name: "members", membersSee: "memberships.status = 'ACTIVE'", key: "memberships.user_id", from: "memberships JOIN users ON users.id = memberships.user_id", row: "'userId', users.id, 'email', users.email, 'role', memberships.role, 'status', memberships.status, 'joinedAt', memberships.joined_at" },
  { name: "invitations", managers: true, key: "invites.id", from: "invites", row: "'inviteId', id, 'email', intended_email, 'role', role, 'expiresAt', expires_at, 'acceptedAt', accepted_at, 'revokedAt', revoked_at" },
  { name: "accounts", key: "scope_accounts.id", from: "scope_accounts LEFT JOIN social_profiles profile ON profile.id = scope_accounts.social_profile_id",
    row: "'accountId', scope_accounts.id, 'platform', scope_accounts.platform, 'handle', display_handle, 'name', display_name, 'identity', identity_status, 'connection', connection_status, 'externalAccountId', profile.external_account_id, 'entityType', profile.entity_type, 'verifiedAt', profile.verified_at, 'postsSince', eligible_posts_since, 'trackingStartedAt', tracking_started_at, 'createdAt', scope_accounts.created_at" },
  { name: "sources", key: "collector_bindings.id", from: "collector_bindings", row: "'sourceId', id, 'accountId', account_id, 'kind', source_kind, 'adapter', adapter_version, 'capability', capability_version, 'status', status, 'createdAt', created_at, 'endedAt', superseded_at" },
  { name: "profileChecks", key: "account_identity_evidence.id", from: "account_identity_evidence", row: "'checkId', id, 'accountId', account_id, 'targetAccountId', target_account_id, 'outcome', outcome, 'review', review_status, 'verifiedPosts', verified_posts, 'rejectedPosts', rejected_posts, 'imported', imported, 'createdAt', created_at, 'decidedAt', decided_at" },
  { name: "posts", key: "posts.id", from: "posts", row: "'postId', id, 'accountId', account_id, 'externalPostId', external_post_id, 'name', manual_dedup_key, 'url', canonical_url, 'publishedAt', published_at, 'discoveredAt', discovered_at, 'content', content_metadata, 'deletionState', deletion_state, 'source', metadata_source" },
  { name: "postReadings", key: "post_snapshots.id", from: "post_snapshots", row: "'readingId', id, 'postId', post_id, 'accountId', account_id, 'sourceId', binding_id, 'observedAt', observed_at, 'collectedAt', collected_at, 'measuredAt', provider_measured_at, 'measurement', measurement_kind, 'periodStart', period_start, 'periodEnd', period_end, 'source', source_kind, 'trust', trust, 'quality', quality, 'replaces', supersedes_snapshot_id, 'withdrawn', withdrawn, 'metrics', metric_metadata" },
  { name: "accountReadings", key: "account_snapshots.id", from: "account_snapshots", row: "'readingId', id, 'accountId', account_id, 'sourceId', binding_id, 'observedAt', observed_at, 'collectedAt', collected_at, 'measuredAt', provider_measured_at, 'measurement', measurement_kind, 'source', source_kind, 'trust', trust, 'quality', quality, 'replaces', supersedes_snapshot_id, 'withdrawn', withdrawn, 'metrics', metric_metadata" },
  // The text of a report about a removed post or account is withheld here, as it is on its page.
  { name: "reports", key: "analysis_reports.id", from: `analysis_reports CROSS JOIN LATERAL (SELECT NOT (EXISTS (SELECT 1 FROM posts WHERE posts.id = analysis_reports.subject_id AND posts.scope_id = analysis_reports.scope_id AND posts.deletion_state = 'ACTIVE')
      OR EXISTS (SELECT 1 FROM scope_accounts WHERE scope_accounts.id = analysis_reports.subject_id AND scope_accounts.scope_id = analysis_reports.scope_id AND scope_accounts.connection_status <> 'DELETING')) AS withheld) removed`,
    row: "'reportId', id, 'subjectType', subject_type, 'subjectId', subject_id, 'state', state, 'asOf', as_of, 'createdAt', created_at, 'provider', provider, 'model', model, 'template', template_version, 'withheld', withheld, 'text', CASE WHEN NOT withheld THEN validated_output END, 'evidence', CASE WHEN NOT withheld THEN evidence END, 'usage', usage" },
  { name: "reportRequests", key: "report_requests.id", from: "report_requests", row: "'requestId', id, 'requestedBy', requested_by_user_id, 'subject', subject, 'state', state, 'failure', failure_code, 'reportId', report_id, 'createdAt', created_at" },
  { name: "imports", key: "import_batches.id", from: "import_batches", row: "'importId', id, 'accountId', account_id, 'state', state, 'summary', summary, 'result', result, 'createdAt', created_at, 'committedAt', committed_at" },
  { name: "collectionRuns", key: "collection_runs.id", from: "collection_runs", row: "'runId', id, 'accountId', account_id, 'trigger', trigger, 'purpose', purpose, 'state', state, 'startedAt', started_at, 'finishedAt', finished_at, 'failure', failure_reason, 'counts', result_counts" },
  { name: "usage", key: "budget_reservations.id", from: "budget_reservations", row: "'usageId', id, 'kind', allowance_type, 'state', state, 'quantity', reserved_quantity::text, 'tokens', reserved_tokens::text, 'costMicros', reserved_cost_micros::text, 'accountId', account_id, 'requestedBy', actor_user_id, 'createdAt', created_at" },
  { name: "activity", managers: true, key: "audit_events.id", from: "audit_events", row: "'eventId', id, 'actorUserId', actor_user_id, 'action', action, 'targets', target_ids, 'at', created_at" },
];
export const EXPORT_LEFT_OUT = ["connection tokens and keys", "session and sign-in records", "queue, schedule and lock records", "raw rows of imported files"];

/**
 * A scope's stored data as one JSON document, in pieces. Each page is read in its own short transaction that checks
 * access again, so a slow download holds no lock or connection and stops when access ends or the scope is erased. The
 * last field, `complete`, is there only when everything was written. Data that changes meanwhile may be partly included.
 */
export async function* exportScope(pool: pg.Pool, input: { actorUserId: string; scopeId: string; now?: Date }): AsyncGenerator<string> {
  const counts: Record<string, number> = {};
  const read = <T extends pg.QueryResultRow>(sql: string, values: unknown[]) => withTransaction(pool, async (client) => {
    const { role } = await authorize(client, input.actorUserId, input.scopeId, "read");
    return { role, rows: (await client.query<T>(sql, values)).rows };
  });
  const scope = await read<{ text: string }>("SELECT json_build_object('kind', kind, 'name', COALESCE(workspace_name, 'Personal'), 'createdAt', created_at)::text AS text FROM scopes WHERE id = $1", [input.scopeId]);
  const manages = scope.role !== "MEMBER";
  const notForMembers = manages ? [] : SECTIONS.filter((section) => section.managers).map((section) => `${section.name} (owners and admins only)`);
  yield `{"format":${JSON.stringify(EXPORT_FORMAT)},"scopeId":${JSON.stringify(input.scopeId)},"exportedAt":${JSON.stringify((input.now ?? new Date()).toISOString())},"scope":${scope.rows[0]!.text},"leftOut":${JSON.stringify([...EXPORT_LEFT_OUT, ...notForMembers])}`;
  for (const section of SECTIONS) {
    if (section.managers && !manages) continue;
    const table = section.key.split(".")[0]!;
    counts[section.name] = 0;
    yield `,\n${JSON.stringify(section.name)}:[`;
    for (let after = "00000000-0000-0000-0000-000000000000"; ;) {
      const page = await read<{ key: string; text: string }>(`SELECT ${section.key} AS key, json_build_object(${section.row})::text AS text FROM ${section.from} WHERE ${table}.scope_id = $1${!manages && section.membersSee ? ` AND ${section.membersSee}` : ""} AND ${section.key} > $2 ORDER BY ${section.key} LIMIT ${PAGE}`, [input.scopeId, after]);
      if (page.rows.length > 0) yield `${counts[section.name] === 0 ? "" : ","}\n${page.rows.map((row) => row.text).join(",\n")}`;
      counts[section.name] = counts[section.name]! + page.rows.length;
      if (page.rows.length < PAGE) break;
      after = page.rows.at(-1)!.key;
    }
    yield "]";
  }
  yield `,\n"counts":${JSON.stringify(counts)},"complete":true}\n`;
}
