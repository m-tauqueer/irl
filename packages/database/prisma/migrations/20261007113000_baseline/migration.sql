-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "scope_kind" AS ENUM ('PERSONAL', 'WORKSPACE');

-- CreateEnum
CREATE TYPE "scope_lifecycle" AS ENUM ('ACTIVE', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "membership_role" AS ENUM ('OWNER', 'ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "membership_status" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "identity_status" AS ENUM ('UNVERIFIED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "connection_status" AS ENUM ('MANUAL_ONLY', 'ACTIVE', 'PAUSED', 'REAUTH_REQUIRED', 'BUDGET_PAUSED', 'DISCONNECTED', 'DELETING');

-- CreateEnum
CREATE TYPE "source_kind" AS ENUM ('OFFICIAL_API', 'MANUAL', 'IMPORT');

-- CreateEnum
CREATE TYPE "measurement_kind" AS ENUM ('LIFETIME', 'INTERVAL', 'POINT_IN_TIME');

-- CreateEnum
CREATE TYPE "metric_availability" AS ENUM ('PRESENT', 'UNSUPPORTED', 'PERMISSION_DENIED', 'WINDOW_EXPIRED', 'NOT_RETURNED', 'FETCH_ERROR');

-- CreateEnum
CREATE TYPE "metric_quality" AS ENUM ('EXACT', 'APPROXIMATE', 'INVALID');

-- CreateEnum
CREATE TYPE "observation_trust" AS ENUM ('API_VERIFIED', 'SELF_REPORTED');

-- CreateEnum
CREATE TYPE "reservation_state" AS ENUM ('PENDING', 'CONFIRMED', 'UNCERTAIN', 'RELEASED');

-- CreateEnum
CREATE TYPE "run_state" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "job_state" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "installation_config" (
    "id" UUID NOT NULL,
    "deployment_cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "installation_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "google_issuer" TEXT NOT NULL,
    "google_subject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "hosted_domain" TEXT NOT NULL,
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMPTZ(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scopes" (
    "id" UUID NOT NULL,
    "kind" "scope_kind" NOT NULL,
    "personal_owner_user_id" UUID,
    "workspace_name" TEXT,
    "lifecycle" "scope_lifecycle" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scopes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "scope_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "membership_role" NOT NULL,
    "status" "membership_status" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("scope_id","user_id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idle_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "authentication_domain" TEXT NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invites" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "intended_email" TEXT NOT NULL,
    "role" "membership_role" NOT NULL,
    "invited_by_user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_by_user_id" UUID,

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "actor_user_id" UUID,
    "worker_id" TEXT,
    "scope_id" UUID,
    "action" TEXT NOT NULL,
    "target_ids" JSONB NOT NULL,
    "metadata" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_profiles" (
    "id" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "identity_namespace" TEXT NOT NULL,
    "external_account_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scope_accounts" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "social_profile_id" UUID,
    "platform" TEXT NOT NULL,
    "display_handle" TEXT,
    "display_name" TEXT,
    "identity_status" "identity_status" NOT NULL DEFAULT 'UNVERIFIED',
    "connection_status" "connection_status" NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "eligible_posts_since" TIMESTAMPTZ(3) NOT NULL,
    "tracking_started_at" TIMESTAMPTZ(3),
    "discovery_checkpoint" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scope_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collector_bindings" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "source_kind" "source_kind" NOT NULL,
    "adapter_version" TEXT NOT NULL,
    "capability_version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "authentication_principal" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMPTZ(3),

    CONSTRAINT "collector_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credentials" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "access_ciphertext" BYTEA NOT NULL,
    "refresh_ciphertext" BYTEA,
    "encryption_key_version" TEXT NOT NULL,
    "credential_version" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "refresh_lease_owner" TEXT,
    "refresh_lease_epoch" INTEGER,
    "refresh_lease_until" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credential_refresh_attempts" (
    "id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "credential_version" INTEGER NOT NULL,
    "account_generation" INTEGER NOT NULL,
    "lease_owner" TEXT NOT NULL,
    "lease_epoch" INTEGER NOT NULL,
    "dispatched_at" TIMESTAMPTZ(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "recovery_state" TEXT NOT NULL,

    CONSTRAINT "credential_refresh_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_attempts" (
    "id" UUID NOT NULL,
    "state_hash" TEXT NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "intended_account_id" UUID,
    "pkce_verifier_ciphertext" BYTEA,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),

    CONSTRAINT "oauth_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "external_post_id" TEXT,
    "manual_dedup_key" TEXT,
    "canonical_url" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "discovered_at" TIMESTAMPTZ(3) NOT NULL,
    "content_metadata" JSONB NOT NULL DEFAULT '{}',
    "deletion_state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "metadata_source" TEXT NOT NULL,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_runs" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "trigger" TEXT NOT NULL,
    "actor_user_id" UUID,
    "idempotency_key" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "state" "run_state" NOT NULL,
    "checkpoints" JSONB NOT NULL DEFAULT '{}',
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "result_counts" JSONB NOT NULL DEFAULT '{}',
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_snapshots" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "collection_run_id" UUID NOT NULL,
    "observation_key" TEXT NOT NULL,
    "observed_at" TIMESTAMPTZ(3) NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "provider_measured_at" TIMESTAMPTZ(3),
    "measurement_kind" "measurement_kind" NOT NULL,
    "period_start" TIMESTAMPTZ(3),
    "period_end" TIMESTAMPTZ(3),
    "source_kind" "source_kind" NOT NULL,
    "trust" "observation_trust" NOT NULL,
    "source_version" TEXT NOT NULL,
    "metric_schema_version" TEXT NOT NULL,
    "quality" "metric_quality" NOT NULL,
    "metric_metadata" JSONB NOT NULL,
    "supersedes_snapshot_id" UUID,
    "impressions" BIGINT,
    "views" BIGINT,
    "reach" BIGINT,
    "likes" BIGINT,
    "replies" BIGINT,
    "comments" BIGINT,
    "reposts" BIGINT,
    "quotes" BIGINT,
    "bookmarks" BIGINT,
    "clicks" BIGINT,
    "profile_visits" BIGINT,

    CONSTRAINT "post_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_snapshots" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "collection_run_id" UUID NOT NULL,
    "observation_key" TEXT NOT NULL,
    "observed_at" TIMESTAMPTZ(3) NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "provider_measured_at" TIMESTAMPTZ(3),
    "measurement_kind" "measurement_kind" NOT NULL,
    "source_kind" "source_kind" NOT NULL,
    "trust" "observation_trust" NOT NULL,
    "source_version" TEXT NOT NULL,
    "metric_schema_version" TEXT NOT NULL,
    "quality" "metric_quality" NOT NULL,
    "metric_metadata" JSONB NOT NULL,
    "followers" BIGINT,
    "following" BIGINT,
    "total_posts" BIGINT,

    CONSTRAINT "account_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "request_attempts" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "endpoint_family" TEXT NOT NULL,
    "attempt_identity" TEXT NOT NULL,
    "dispatched_at" TIMESTAMPTZ(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "resource_estimate" JSONB NOT NULL,
    "rate_limit_metadata" JSONB NOT NULL DEFAULT '{}',
    "reconciliation_state" TEXT NOT NULL,

    CONSTRAINT "request_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_policies" (
    "id" UUID NOT NULL,
    "scope_id" UUID,
    "user_id" UUID,
    "enabled_collectors" JSONB NOT NULL,
    "manual_cooldown" TEXT NOT NULL,
    "ai_request_limit" INTEGER NOT NULL,
    "ai_token_limit" INTEGER NOT NULL,
    "effective_version" INTEGER NOT NULL,

    CONSTRAINT "usage_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_reservations" (
    "id" UUID NOT NULL,
    "request_identity" TEXT NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID,
    "actor_user_id" UUID,
    "allowance_type" TEXT NOT NULL,
    "reserved_quantity" BIGINT NOT NULL,
    "state" "reservation_state" NOT NULL,
    "estimate_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "budget_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_ledger_entries" (
    "id" UUID NOT NULL,
    "attempt_id" UUID,
    "reservation_id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "estimated_usage" BIGINT NOT NULL,
    "observed_usage" BIGINT,
    "evidence_source" TEXT NOT NULL,
    "reconciliation" JSONB NOT NULL,

    CONSTRAINT "usage_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analysis_reports" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "facts_schema_version" TEXT NOT NULL,
    "algorithm_version" TEXT NOT NULL,
    "evidence_snapshot_ids" JSONB NOT NULL,
    "as_of" TIMESTAMPTZ(3) NOT NULL,
    "knowledge_cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "template_version" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "validated_output" JSONB,
    "usage" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analysis_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_jobs" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subject_ids" JSONB NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "state" "job_state" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_google_issuer_google_subject_key" ON "users"("google_issuer", "google_subject");

-- CreateIndex
CREATE UNIQUE INDEX "scopes_personal_owner_user_id_key" ON "scopes"("personal_owner_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");

-- CreateIndex
CREATE INDEX "audit_events_scope_id_created_at_idx" ON "audit_events"("scope_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_profiles_platform_identity_namespace_external_accoun_key" ON "social_profiles"("platform", "identity_namespace", "external_account_id", "entity_type");

-- CreateIndex
CREATE UNIQUE INDEX "scope_accounts_social_profile_id_key" ON "scope_accounts"("social_profile_id");

-- CreateIndex
CREATE INDEX "scope_accounts_scope_id_idx" ON "scope_accounts"("scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "scope_accounts_id_scope_id_key" ON "scope_accounts"("id", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "collector_bindings_id_account_id_scope_id_key" ON "collector_bindings"("id", "account_id", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_attempts_state_hash_key" ON "oauth_attempts"("state_hash");

-- CreateIndex
CREATE INDEX "posts_account_id_published_at_id_idx" ON "posts"("account_id", "published_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "posts_id_scope_id_key" ON "posts"("id", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "posts_id_account_id_scope_id_key" ON "posts"("id", "account_id", "scope_id");

-- CreateIndex
CREATE INDEX "collection_runs_account_id_state_created_at_idx" ON "collection_runs"("account_id", "state", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "collection_runs_id_account_id_scope_id_key" ON "collection_runs"("id", "account_id", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "collection_runs_scope_id_idempotency_key_key" ON "collection_runs"("scope_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "post_snapshots_observation_key_key" ON "post_snapshots"("observation_key");

-- CreateIndex
CREATE INDEX "post_snapshots_post_id_observed_at_id_idx" ON "post_snapshots"("post_id", "observed_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "account_snapshots_observation_key_key" ON "account_snapshots"("observation_key");

-- CreateIndex
CREATE INDEX "account_snapshots_account_id_observed_at_id_idx" ON "account_snapshots"("account_id", "observed_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "request_attempts_run_id_attempt_identity_key" ON "request_attempts"("run_id", "attempt_identity");

-- CreateIndex
CREATE UNIQUE INDEX "budget_reservations_scope_id_request_identity_key" ON "budget_reservations"("scope_id", "request_identity");

-- CreateIndex
CREATE INDEX "analysis_reports_scope_id_subject_id_created_at_idx" ON "analysis_reports"("scope_id", "subject_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "application_jobs_scope_id_idempotency_key_key" ON "application_jobs"("scope_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "scopes" ADD CONSTRAINT "scopes_personal_owner_user_id_fkey" FOREIGN KEY ("personal_owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_accepted_by_user_id_fkey" FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scope_accounts" ADD CONSTRAINT "scope_accounts_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scope_accounts" ADD CONSTRAINT "scope_accounts_social_profile_id_fkey" FOREIGN KEY ("social_profile_id") REFERENCES "social_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collector_bindings" ADD CONSTRAINT "collector_bindings_account_id_scope_id_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_binding_id_account_id_scope_id_fkey" FOREIGN KEY ("binding_id", "account_id", "scope_id") REFERENCES "collector_bindings"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_refresh_attempts" ADD CONSTRAINT "credential_refresh_attempts_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_account_id_scope_id_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_runs" ADD CONSTRAINT "collection_runs_account_id_scope_id_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_snapshots" ADD CONSTRAINT "post_snapshots_post_id_account_id_scope_id_fkey" FOREIGN KEY ("post_id", "account_id", "scope_id") REFERENCES "posts"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_snapshots" ADD CONSTRAINT "post_snapshots_binding_id_account_id_scope_id_fkey" FOREIGN KEY ("binding_id", "account_id", "scope_id") REFERENCES "collector_bindings"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_snapshots" ADD CONSTRAINT "post_snapshots_collection_run_id_account_id_scope_id_fkey" FOREIGN KEY ("collection_run_id", "account_id", "scope_id") REFERENCES "collection_runs"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_snapshots" ADD CONSTRAINT "post_snapshots_supersedes_snapshot_id_fkey" FOREIGN KEY ("supersedes_snapshot_id") REFERENCES "post_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_account_id_scope_id_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_binding_id_account_id_scope_id_fkey" FOREIGN KEY ("binding_id", "account_id", "scope_id") REFERENCES "collector_bindings"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_collection_run_id_account_id_scope_id_fkey" FOREIGN KEY ("collection_run_id", "account_id", "scope_id") REFERENCES "collection_runs"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request_attempts" ADD CONSTRAINT "request_attempts_run_id_account_id_scope_id_fkey" FOREIGN KEY ("run_id", "account_id", "scope_id") REFERENCES "collection_runs"("id", "account_id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_policies" ADD CONSTRAINT "usage_policies_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_ledger_entries" ADD CONSTRAINT "usage_ledger_entries_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "request_attempts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_ledger_entries" ADD CONSTRAINT "usage_ledger_entries_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "budget_reservations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analysis_reports" ADD CONSTRAINT "analysis_reports_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_jobs" ADD CONSTRAINT "application_jobs_scope_id_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Canonical constraints Prisma does not model.

ALTER TABLE "installation_config"
  ADD CONSTRAINT "installation_config_singleton"
  CHECK ("id" = '00000000-0000-4000-8000-000000000001');

ALTER TABLE "scopes"
  ADD CONSTRAINT "scopes_kind_owner_check"
  CHECK (
    ("kind" = 'PERSONAL' AND "personal_owner_user_id" IS NOT NULL AND "workspace_name" IS NULL)
    OR ("kind" = 'WORKSPACE' AND "personal_owner_user_id" IS NULL AND "workspace_name" IS NOT NULL)
  );

ALTER TABLE "scope_accounts"
  ADD CONSTRAINT "scope_accounts_manual_identity_check"
  CHECK (
    ("identity_status" = 'UNVERIFIED' AND "social_profile_id" IS NULL)
    OR ("identity_status" = 'VERIFIED' AND "social_profile_id" IS NOT NULL)
  );

ALTER TABLE "scope_accounts"
  ADD CONSTRAINT "scope_accounts_manual_connection_check"
  CHECK ("connection_status" <> 'MANUAL_ONLY' OR "identity_status" = 'UNVERIFIED');

CREATE UNIQUE INDEX "posts_external_id_key"
  ON "posts" ("account_id", "external_post_id")
  WHERE "external_post_id" IS NOT NULL;

CREATE UNIQUE INDEX "posts_manual_dedup_key"
  ON "posts" ("account_id", "manual_dedup_key")
  WHERE "manual_dedup_key" IS NOT NULL;

ALTER TABLE "post_snapshots"
  ADD CONSTRAINT "post_snapshots_time_check"
  CHECK ("collected_at" >= "observed_at");

ALTER TABLE "post_snapshots"
  ADD CONSTRAINT "post_snapshots_period_check"
  CHECK (
    ("measurement_kind" = 'INTERVAL' AND "period_start" IS NOT NULL AND "period_end" IS NOT NULL AND "period_end" > "period_start")
    OR ("measurement_kind" <> 'INTERVAL' AND "period_start" IS NULL AND "period_end" IS NULL)
  );

ALTER TABLE "post_snapshots"
  ADD CONSTRAINT "post_snapshots_source_trust_check"
  CHECK (
    ("source_kind" IN ('MANUAL', 'IMPORT') AND "trust" = 'SELF_REPORTED')
    OR ("source_kind" = 'OFFICIAL_API' AND "trust" = 'API_VERIFIED')
  );

ALTER TABLE "account_snapshots"
  ADD CONSTRAINT "account_snapshots_time_check"
  CHECK ("collected_at" >= "observed_at");

ALTER TABLE "account_snapshots"
  ADD CONSTRAINT "account_snapshots_source_trust_check"
  CHECK (
    ("source_kind" IN ('MANUAL', 'IMPORT') AND "trust" = 'SELF_REPORTED')
    OR ("source_kind" = 'OFFICIAL_API' AND "trust" = 'API_VERIFIED')
  );

CREATE UNIQUE INDEX "credentials_id_account_scope_key"
  ON "credentials" ("id", "account_id", "scope_id");

ALTER TABLE "credential_refresh_attempts"
  ADD CONSTRAINT "credential_refresh_attempts_account_scope_fkey"
  FOREIGN KEY ("credential_id", "account_id", "scope_id")
  REFERENCES "credentials" ("id", "account_id", "scope_id");

CREATE UNIQUE INDEX "request_attempts_id_account_scope_key"
  ON "request_attempts" ("id", "account_id", "scope_id");

ALTER TABLE "usage_ledger_entries"
  ADD CONSTRAINT "usage_ledger_entries_attempt_scope_fkey"
  FOREIGN KEY ("attempt_id", "account_id", "scope_id")
  REFERENCES "request_attempts" ("id", "account_id", "scope_id");

CREATE FUNCTION "workspace_scope_required"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  scope_kind "scope_kind";
BEGIN
  SELECT "kind" INTO scope_kind FROM "scopes" WHERE "id" = NEW."scope_id";
  IF scope_kind IS DISTINCT FROM 'WORKSPACE' THEN
    RAISE EXCEPTION 'workspace membership is required';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "memberships_workspace_scope"
  BEFORE INSERT OR UPDATE OF "scope_id" ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION "workspace_scope_required"();

CREATE TRIGGER "invites_workspace_scope"
  BEFORE INSERT OR UPDATE OF "scope_id" ON "invites"
  FOR EACH ROW EXECUTE FUNCTION "workspace_scope_required"();

CREATE FUNCTION "protect_last_workspace_owner"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  removing_owner boolean;
  scope_lifecycle "scope_lifecycle";
  remaining integer;
  target_scope uuid;
BEGIN
  removing_owner := OLD."role" = 'OWNER' AND OLD."status" = 'ACTIVE'
    AND (TG_OP = 'DELETE' OR NEW."role" <> 'OWNER' OR NEW."status" <> 'ACTIVE');
  IF removing_owner THEN
    target_scope := OLD."scope_id";
    SELECT "lifecycle" INTO scope_lifecycle FROM "scopes" WHERE "id" = target_scope;
    IF scope_lifecycle = 'ACTIVE' THEN
      SELECT count(*) INTO remaining
      FROM "memberships"
      WHERE "scope_id" = target_scope
        AND "role" = 'OWNER'
        AND "status" = 'ACTIVE'
        AND "user_id" <> OLD."user_id";
      IF remaining = 0 THEN
        RAISE EXCEPTION 'active workspace owner required';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "memberships_protect_last_owner"
  BEFORE UPDATE OR DELETE ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION "protect_last_workspace_owner"();

CREATE FUNCTION "enforce_metric_column"(metadata jsonb, column_name text, column_value bigint) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  entry jsonb;
  availability text;
  quality text;
  display text;
BEGIN
  entry := metadata -> column_name;
  IF column_value IS NULL AND entry IS NULL THEN
    RETURN;
  END IF;
  IF column_value IS NOT NULL AND column_value < 0 THEN
    RAISE EXCEPTION 'negative metric %', column_name;
  END IF;
  IF entry IS NULL THEN
    RAISE EXCEPTION 'metric % is missing metadata', column_name;
  END IF;
  availability := entry ->> 'availability';
  quality := entry ->> 'quality';
  IF availability IS NULL OR quality IS NULL THEN
    RAISE EXCEPTION 'metric % metadata is incomplete', column_name;
  END IF;
  IF availability <> 'PRESENT' THEN
    IF column_value IS NOT NULL THEN
      RAISE EXCEPTION 'missing metric % cannot be stored as a number', column_name;
    END IF;
    RETURN;
  END IF;
  IF quality = 'EXACT' THEN
    IF column_value IS NULL OR column_value::text IS DISTINCT FROM entry ->> 'value' THEN
      RAISE EXCEPTION 'exact metric % does not match its integer value', column_name;
    END IF;
    RETURN;
  END IF;
  IF quality = 'APPROXIMATE' THEN
    display := entry ->> 'display';
    IF column_value IS NOT NULL OR display IS NULL OR display = '' OR display ~ '^-?(0|[1-9][0-9]*)$' THEN
      RAISE EXCEPTION 'approximate metric % must keep a non-integer display', column_name;
    END IF;
    RETURN;
  END IF;
  IF column_value IS NOT NULL THEN
    RAISE EXCEPTION 'invalid metric % cannot store a number', column_name;
  END IF;
END;
$$;

CREATE FUNCTION "enforce_post_snapshot_metrics"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  post_published timestamptz;
BEGIN
  SELECT "published_at" INTO post_published FROM "posts" WHERE "id" = NEW."post_id";
  IF post_published IS NOT NULL AND NEW."observed_at" < post_published THEN
    RAISE EXCEPTION 'observed_at precedes published_at';
  END IF;
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'impressions', NEW."impressions");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'views', NEW."views");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'reach', NEW."reach");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'likes', NEW."likes");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'replies', NEW."replies");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'comments', NEW."comments");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'reposts', NEW."reposts");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'quotes', NEW."quotes");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'bookmarks', NEW."bookmarks");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'clicks', NEW."clicks");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'profile_visits', NEW."profile_visits");
  RETURN NEW;
END;
$$;

CREATE TRIGGER "post_snapshots_metric_agreement"
  BEFORE INSERT OR UPDATE ON "post_snapshots"
  FOR EACH ROW EXECUTE FUNCTION "enforce_post_snapshot_metrics"();

CREATE FUNCTION "enforce_account_snapshot_metrics"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'followers', NEW."followers");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'following', NEW."following");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'total_posts', NEW."total_posts");
  RETURN NEW;
END;
$$;

CREATE TRIGGER "account_snapshots_metric_agreement"
  BEFORE INSERT OR UPDATE ON "account_snapshots"
  FOR EACH ROW EXECUTE FUNCTION "enforce_account_snapshot_metrics"();

CREATE FUNCTION "posts_respect_account_cutoff"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  account_cutoff timestamptz;
BEGIN
  SELECT "eligible_posts_since" INTO account_cutoff FROM "scope_accounts" WHERE "id" = NEW."account_id";
  IF NEW."published_at" IS NOT NULL AND NEW."published_at" < account_cutoff THEN
    RAISE EXCEPTION 'published_at precedes eligible_posts_since';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "posts_account_cutoff"
  BEFORE INSERT OR UPDATE OF "published_at", "account_id" ON "posts"
  FOR EACH ROW EXECUTE FUNCTION "posts_respect_account_cutoff"();
