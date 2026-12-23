import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import pg from "pg";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const installationId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000010";
const secondUserId = "00000000-0000-4000-8000-000000000013";
const personalScopeId = "00000000-0000-4000-8000-000000000011";
const workspaceScopeId = "00000000-0000-4000-8000-000000000012";
const accountA = "00000000-0000-4000-8000-000000000014";
const accountB = "00000000-0000-4000-8000-000000000015";
const profileId = "00000000-0000-4000-8000-000000000016";
const postId = "00000000-0000-4000-8000-000000000017";
const bindingId = "00000000-0000-4000-8000-000000000018";
const runId = "00000000-0000-4000-8000-000000000019";
const cutoff = "2026-10-07T00:00:00.000Z";

function databaseUrl(name) {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(name) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
}

function migrate(name) {
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    {
      env: { ...process.env, DATABASE_URL: databaseUrl(name) },
      stdio: "pipe",
    },
  );
}

async function expectSqlError(client, sql, params, text) {
  await assert.rejects(client.query(sql, params), (error) => {
    assert.equal(typeof error.message, "string");
    if (text) {
      assert.match(error.message, new RegExp(text, "i"));
    }
    return true;
  });
}

test("baseline migration applies to an empty database and again to an earlier empty database", async () => {
  await recreate("irl_empty");
  await recreate("irl_earlier");
  migrate("irl_empty");
  migrate("irl_earlier");
  migrate("irl_empty");
  const client = new pg.Client({ connectionString: databaseUrl("irl_earlier") });
  await client.connect();
  const tables = await client.query("SELECT to_regclass('public.scopes') AS scopes, to_regclass('public.post_snapshots') AS snapshots");
  assert.equal(tables.rows[0].scopes, "scopes");
  assert.equal(tables.rows[0].snapshots, "post_snapshots");
  await client.end();
});

test("scope, manual identity, verified claim, and same-scope account constraints", async () => {
  const client = new pg.Client({ connectionString: databaseUrl("irl_empty") });
  await client.connect();
  await client.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2)", [installationId, cutoff]);
  await expectSqlError(
    client,
    "INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2)",
    ["00000000-0000-4000-8000-000000000099", cutoff],
  );
  await client.query(
    "INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'subject-1', 'owner@example.com', 'example.com'), ($2, 'https://accounts.google.com', 'subject-2', 'member@example.com', 'example.com')",
    [userId, secondUserId],
  );
  await client.query(
    "INSERT INTO scopes (id, kind, personal_owner_user_id, lifecycle) VALUES ($1, 'PERSONAL', $2, 'ACTIVE')",
    [personalScopeId, userId],
  );
  await client.query(
    "INSERT INTO scopes (id, kind, workspace_name, lifecycle) VALUES ($1, 'WORKSPACE', 'Workspace', 'ACTIVE')",
    [workspaceScopeId],
  );
  await expectSqlError(
    client,
    "INSERT INTO scopes (id, kind, lifecycle) VALUES ($1, 'PERSONAL', 'ACTIVE')",
    ["00000000-0000-4000-8000-000000000021"],
  );
  await expectSqlError(
    client,
    "INSERT INTO memberships (scope_id, user_id, role) VALUES ($1, $2, 'MEMBER')",
    [personalScopeId, secondUserId],
    "workspace",
  );
  await client.query("INSERT INTO memberships (scope_id, user_id, role) VALUES ($1, $2, 'OWNER')", [workspaceScopeId, userId]);
  await expectSqlError(
    client,
    "UPDATE memberships SET status = 'REMOVED' WHERE scope_id = $1 AND user_id = $2",
    [workspaceScopeId, userId],
    "owner",
  );

  await client.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', $3), ($4, $2, 'x', 'UNVERIFIED', 'MANUAL_ONLY', $3)",
    [accountA, workspaceScopeId, cutoff, accountB],
  );
  await client.query(
    "INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x-user', 'ext-1', 'user', $2)",
    [profileId, cutoff],
  );
  await expectSqlError(
    client,
    "INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'x-user', 'ext-1', 'user', $2)",
    ["00000000-0000-4000-8000-000000000022", cutoff],
  );
  await client.query("UPDATE scope_accounts SET identity_status = 'VERIFIED', connection_status = 'ACTIVE', social_profile_id = $2 WHERE id = $1", [accountA, profileId]);
  await expectSqlError(
    client,
    "UPDATE scope_accounts SET identity_status = 'VERIFIED', connection_status = 'ACTIVE', social_profile_id = $2 WHERE id = $1",
    [accountB, profileId],
  );

  await client.query(
    "INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'MANUAL', '0', 'observation-manual-stub-v1', 'ACTIVE')",
    [bindingId, workspaceScopeId, accountA],
  );
  await client.query(
    "INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, 'local-post', $4, $4, 'manual')",
    [postId, workspaceScopeId, accountA, "2026-10-07T01:00:00.000Z"],
  );
  await client.query(
    "INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state) VALUES ($1, $2, $3, 'manual', 'run-1', 1, 'SUCCEEDED')",
    [runId, workspaceScopeId, accountA],
  );

  const exact = {
    likes: { availability: "PRESENT", quality: "EXACT", value: "0" },
  };
  await client.query(
    `INSERT INTO post_snapshots (
      id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key,
      observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
      metric_schema_version, quality, metric_metadata, likes
    ) VALUES (
      $1, $2, $3, $4, $5, $6, 'obs-exact',
      $7, $7, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual',
      'observation-manual-stub-v1', 'EXACT', $8::jsonb, 0
    )`,
    ["00000000-0000-4000-8000-000000000030", workspaceScopeId, accountA, postId, bindingId, runId, "2026-10-07T02:00:00.000Z", JSON.stringify(exact)],
  );
  await expectSqlError(
    client,
    `INSERT INTO post_snapshots (
      id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key,
      observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
      metric_schema_version, quality, metric_metadata, likes
    ) VALUES (
      $1, $2, $3, $4, $5, $6, 'obs-missing-zero',
      $7, $7, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual',
      'observation-manual-stub-v1', 'EXACT', $8::jsonb, 0
    )`,
    [
      "00000000-0000-4000-8000-000000000031",
      workspaceScopeId,
      accountA,
      postId,
      bindingId,
      runId,
      "2026-10-07T03:00:00.000Z",
      JSON.stringify({ likes: { availability: "NOT_RETURNED", quality: "EXACT" } }),
    ],
    "missing metric",
  );
  await client.query(
    `INSERT INTO post_snapshots (
      id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key,
      observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
      metric_schema_version, quality, metric_metadata
    ) VALUES (
      $1, $2, $3, $4, $5, $6, 'obs-approximate',
      $7, $7, 'LIFETIME', 'IMPORT', 'SELF_REPORTED', 'import',
      'observation-manual-stub-v1', 'APPROXIMATE', $8::jsonb
    )`,
    [
      "00000000-0000-4000-8000-000000000032",
      workspaceScopeId,
      accountA,
      postId,
      bindingId,
      runId,
      "2026-10-07T04:00:00.000Z",
      JSON.stringify({ views: { availability: "PRESENT", quality: "APPROXIMATE", display: "1.2K" } }),
    ],
  );
  await expectSqlError(
    client,
    `INSERT INTO post_snapshots (
      id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key,
      observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
      metric_schema_version, quality, metric_metadata
    ) VALUES (
      $1, $2, $3, $4, $5, $6, 'obs-wrong-account',
      $7, $7, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual',
      'observation-manual-stub-v1', 'EXACT', '{}'::jsonb
    )`,
    ["00000000-0000-4000-8000-000000000033", workspaceScopeId, accountB, postId, bindingId, runId, "2026-10-07T05:00:00.000Z"],
  );
  await expectSqlError(
    client,
    "INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source) VALUES ($1, $2, $3, 'too-early', $4, $4, 'OFFICIAL_API')",
    ["00000000-0000-4000-8000-000000000034", workspaceScopeId, accountA, "2026-10-06T00:00:00.000Z"],
    "eligible_posts_since",
  );
  await expectSqlError(
    client,
    `INSERT INTO post_snapshots (
      id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key,
      observed_at, collected_at, measurement_kind, source_kind, trust, source_version,
      metric_schema_version, quality, metric_metadata
    ) VALUES (
      $1, $2, $3, $4, $5, $6, 'obs-official-manual',
      $7, $7, 'LIFETIME', 'MANUAL', 'API_VERIFIED', 'manual',
      'observation-manual-stub-v1', 'EXACT', '{}'::jsonb
    )`,
    ["00000000-0000-4000-8000-000000000035", workspaceScopeId, accountA, postId, bindingId, runId, "2026-10-07T06:00:00.000Z"],
  );
  await client.end();
});
