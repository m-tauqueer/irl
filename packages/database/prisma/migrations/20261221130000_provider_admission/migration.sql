-- P04.S01: one transactional admission for every outbound provider attempt.
-- Provider units have their own installation/scope/requester ceilings. Zero means no provider call.
ALTER TABLE "usage_policies" ADD COLUMN "provider_unit_limit" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "usage_policies" ADD CONSTRAINT "usage_policies_provider_unit_limit_nonnegative" CHECK ("provider_unit_limit" >= 0);

-- Operator-recorded provider allowance (for X: a promotional credit grant or a prepaid balance).
-- No application function creates or tops up a row: there is no purchase and no automatic recharge.
CREATE TABLE "provider_allowances" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "funding" TEXT NOT NULL,
    "total_units" BIGINT NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "pricing_version" TEXT NOT NULL,
    "evidence_source" TEXT NOT NULL,
    "disabled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_allowances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_allowances_funding_check" CHECK ("funding" IN ('FREE_GRANT', 'PREPAID')),
    CONSTRAINT "provider_allowances_units_check" CHECK ("total_units" >= 0),
    CONSTRAINT "provider_allowances_evidence_check" CHECK ("evidence_source" IN ('OPERATOR', 'PROVIDER'))
);
CREATE INDEX "provider_allowances_provider_idx" ON "provider_allowances" ("provider", "disabled_at");

-- A provider reservation records what it was admitted against, its lease, and whether it was dispatched.
-- Provider rows written by the earlier fixture admission had no allowance, lease or operation. None could
-- have been dispatched (no handler existed), so open ones are released here and never block or count again.
-- The shape check is NOT VALID so those settled rows stay as history.
UPDATE "budget_reservations" SET "state" = 'RELEASED', "updated_at" = CURRENT_TIMESTAMP
WHERE "allowance_type" = 'provider' AND "state" IN ('PENDING', 'UNCERTAIN');
ALTER TABLE "budget_reservations"
    ADD COLUMN "provider_allowance_id" UUID,
    ADD COLUMN "purpose" TEXT,
    ADD COLUMN "operation_id" TEXT,
    ADD COLUMN "attempt" INTEGER,
    ADD COLUMN "pricing_version" TEXT,
    ADD COLUMN "capability_version" TEXT,
    ADD COLUMN "lease_until" TIMESTAMPTZ(3),
    ADD COLUMN "dispatched_at" TIMESTAMPTZ(3),
    ADD COLUMN "request_attempt_id" UUID,
    ADD COLUMN "generation" INTEGER;
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_provider_allowance_fkey"
    FOREIGN KEY ("provider_allowance_id") REFERENCES "provider_allowances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_provider_shape_check" CHECK (
    "allowance_type" <> 'provider' OR (
        "account_id" IS NOT NULL AND "provider_allowance_id" IS NOT NULL AND "purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS')
        AND "operation_id" IS NOT NULL AND "attempt" >= 1 AND "lease_until" IS NOT NULL AND "generation" >= 1
    )
) NOT VALID;
-- A dispatched reservation can never be pending without a request attempt row.
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_dispatch_check" CHECK (
    ("dispatched_at" IS NULL) = ("request_attempt_id" IS NULL)
);
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_request_attempt_fkey"
    FOREIGN KEY ("request_attempt_id") REFERENCES "request_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "budget_reservations_provider_account_idx" ON "budget_reservations" ("account_id", "state", "purpose") WHERE "allowance_type" = 'provider';
CREATE INDEX "budget_reservations_provider_allowance_idx" ON "budget_reservations" ("provider_allowance_id", "state") WHERE "provider_allowance_id" IS NOT NULL;

-- One final ledger entry per reservation: a second confirm or release cannot write a second entry.
CREATE UNIQUE INDEX "usage_ledger_entries_reservation_key" ON "usage_ledger_entries" ("reservation_id");

-- A provider retry-after hold for the account.
ALTER TABLE "scope_accounts" ADD COLUMN "collection_not_before" TIMESTAMPTZ(3);

-- Identical in-flight collection work for one account coalesces onto one job.
ALTER TABLE "application_jobs" ADD COLUMN "coalesce_key" TEXT;
ALTER TABLE "application_jobs" ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE UNIQUE INDEX "application_jobs_inflight_coalesce_key" ON "application_jobs" ("scope_id", "coalesce_key")
    WHERE "coalesce_key" IS NOT NULL AND "state" IN ('PENDING', 'RUNNING');
