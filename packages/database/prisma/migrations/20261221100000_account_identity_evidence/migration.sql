-- Stub-to-official upgrades record provider-verified identity evidence.
-- A same-scope duplicate opens a PENDING review instead of merging histories.
-- Existing migrations are unchanged.

CREATE TABLE "account_identity_evidence" (
  "id" UUID NOT NULL,
  "scope_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "target_account_id" UUID,
  "social_profile_id" UUID,
  "collector_id" TEXT NOT NULL,
  "adapter_version" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "review_status" TEXT,
  "verified_posts" JSONB NOT NULL DEFAULT '[]',
  "rejected_posts" JSONB NOT NULL DEFAULT '[]',
  "imported" JSONB NOT NULL DEFAULT '[]',
  "requested_by_user_id" UUID,
  "decided_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_at" TIMESTAMPTZ(3),
  CONSTRAINT "account_identity_evidence_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_account_scope_fkey"
  FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id");

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_target_scope_fkey"
  FOREIGN KEY ("target_account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id");

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_profile_fkey"
  FOREIGN KEY ("social_profile_id") REFERENCES "social_profiles"("id");

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_requested_by_fkey"
  FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_decided_by_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_outcome_check"
  CHECK (
    ("outcome" = 'VERIFIED' AND "review_status" IS NULL AND "social_profile_id" IS NOT NULL AND "target_account_id" IS NULL)
    OR ("outcome" = 'AUTHOR_MISMATCH' AND "review_status" IS NULL AND "target_account_id" IS NULL)
    OR ("outcome" = 'OWNERSHIP_CONFLICT' AND "review_status" IS NULL AND "social_profile_id" IS NULL AND "target_account_id" IS NULL)
    OR ("outcome" = 'REVIEW_REQUIRED' AND "review_status" IN ('PENDING', 'APPROVED', 'REJECTED')
        AND "social_profile_id" IS NOT NULL AND "target_account_id" IS NOT NULL AND "target_account_id" <> "account_id")
  );

ALTER TABLE "account_identity_evidence"
  ADD CONSTRAINT "account_identity_evidence_decision_check"
  CHECK ((COALESCE("review_status", '') IN ('APPROVED', 'REJECTED')) = ("decided_at" IS NOT NULL));

CREATE UNIQUE INDEX "account_identity_evidence_one_pending_review"
  ON "account_identity_evidence" ("account_id")
  WHERE "review_status" = 'PENDING';

CREATE INDEX "account_identity_evidence_scope_created_idx"
  ON "account_identity_evidence" ("scope_id", "created_at");
