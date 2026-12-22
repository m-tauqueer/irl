-- The live X read path (decision 0023). No table is added; every row below already goes with its scope in erase_scope.

-- Asking X whose login was saved is a counted provider call like any other, made before the account is verified.
ALTER TABLE "budget_reservations" DROP CONSTRAINT "budget_reservations_provider_shape_check";
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_provider_shape_check" CHECK (
    "erased_at" IS NOT NULL OR "allowance_type" <> 'provider' OR (
        "account_id" IS NOT NULL AND "provider_allowance_id" IS NOT NULL AND "purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS', 'IDENTITY')
        AND "operation_id" IS NOT NULL AND "attempt" >= 1 AND "lease_until" IS NOT NULL AND "generation" >= 1
    )
) NOT VALID;
ALTER TABLE "collection_runs" DROP CONSTRAINT "collection_runs_purpose_check";
ALTER TABLE "collection_runs" ADD CONSTRAINT "collection_runs_purpose_check" CHECK ("purpose" IS NULL OR "purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS', 'IDENTITY'));

-- When the operator last saw automatic recharge switched off in the provider's console. Live X reads need it.
ALTER TABLE "provider_allowances" ADD COLUMN "recharge_off_checked_at" TIMESTAMPTZ(3);
-- Why irl itself stopped using an allowance: the provider asked for payment. Null when an operator disabled it.
ALTER TABLE "provider_allowances" ADD COLUMN "stopped_reason" TEXT;
ALTER TABLE "provider_allowances" ADD CONSTRAINT "provider_allowances_stopped_check" CHECK ("stopped_reason" IS NULL OR ("stopped_reason" = 'PAYMENT_REQUIRED' AND "disabled_at" IS NOT NULL));
