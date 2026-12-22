-- P07.S02: durable AI reports with one admission for requests, tokens, concurrency and money.
-- Every ceiling starts at zero, and zero denies. The ceiling belongs to a rate card version: a new price list
-- stops generation until the operator sets the ceiling again.
ALTER TABLE "usage_policies"
    ADD COLUMN "ai_concurrency_limit" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "ai_cost_limit_micros" BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN "ai_rate_card_version" TEXT;
ALTER TABLE "usage_policies" ADD CONSTRAINT "usage_policies_ai_ceilings_nonnegative" CHECK ("ai_concurrency_limit" >= 0 AND "ai_cost_limit_micros" >= 0);

-- Operator-recorded prices, in millionths of a US dollar per million tokens. No application code writes a row.
CREATE TABLE "ai_rate_cards" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "input_micros_per_million_tokens" BIGINT NOT NULL,
    "output_micros_per_million_tokens" BIGINT NOT NULL,
    "valid_until" TIMESTAMPTZ(3) NOT NULL,
    "disabled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_rate_cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_rate_cards_provider_check" CHECK ("provider" IN ('claude', 'openai')),
    CONSTRAINT "ai_rate_cards_currency_check" CHECK ("currency" = 'USD'),
    CONSTRAINT "ai_rate_cards_price_check" CHECK ("input_micros_per_million_tokens" > 0 AND "output_micros_per_million_tokens" > 0)
);
CREATE UNIQUE INDEX "ai_rate_cards_version_key" ON "ai_rate_cards" ("provider", "model", "version");

-- One requested report. The evidence is fixed when the request is accepted and compared again before use.
CREATE TABLE "report_requests" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "subject" JSONB NOT NULL,
    "subject_id" UUID NOT NULL,
    "account_generation" INTEGER NOT NULL,
    "as_of" TIMESTAMPTZ(3) NOT NULL,
    "knowledge_cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "evidence" JSONB NOT NULL,
    "evidence_hash" TEXT NOT NULL,
    "cache_key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "failure_code" TEXT,
    "report_id" UUID,
    "not_before" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_requests_state_check" CHECK ("state" IN ('QUEUED', 'RUNNING', 'READY', 'FAILED')),
    CONSTRAINT "report_requests_outcome_check" CHECK (("state" = 'READY') = ("report_id" IS NOT NULL) AND ("state" = 'FAILED') = ("failure_code" IS NOT NULL)),
    CONSTRAINT "report_requests_account_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "report_requests_requester_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "report_requests_id_scope_key" ON "report_requests" ("id", "scope_id");
CREATE UNIQUE INDEX "report_requests_operation_key" ON "report_requests" ("scope_id", "operation_id");
CREATE UNIQUE INDEX "report_requests_inflight_key" ON "report_requests" ("scope_id", "cache_key") WHERE "state" IN ('QUEUED', 'RUNNING');
CREATE INDEX "report_requests_scope_created_idx" ON "report_requests" ("scope_id", "created_at");

ALTER TABLE "analysis_reports" ADD COLUMN "evidence" JSONB, ADD COLUMN "evidence_hash" TEXT;
ALTER TABLE "report_requests" ADD CONSTRAINT "report_requests_report_fkey" FOREIGN KEY ("report_id") REFERENCES "analysis_reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- One stored model report per cache key. Reports written before this migration carry no evidence and never match.
CREATE UNIQUE INDEX "analysis_reports_cache_key" ON "analysis_reports" ("scope_id", "input_hash") WHERE "evidence_hash" IS NOT NULL;

-- Evidence and published text never change. A correction is a new request; deletion stays possible.
CREATE FUNCTION "keep_report_evidence"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'report evidence is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "report_requests_evidence_immutable" BEFORE UPDATE OF "scope_id", "account_id", "requested_by_user_id", "subject", "subject_id", "account_generation", "as_of", "knowledge_cutoff_at", "evidence", "evidence_hash", "cache_key", "provider", "model"
    ON "report_requests" FOR EACH ROW EXECUTE FUNCTION "keep_report_evidence"();
CREATE TRIGGER "analysis_reports_evidence_immutable" BEFORE UPDATE OF "scope_id", "subject_id", "evidence", "evidence_hash", "input_hash", "as_of", "knowledge_cutoff_at", "provider", "model", "validated_output"
    ON "analysis_reports" FOR EACH ROW WHEN (OLD."evidence_hash" IS NOT NULL) EXECUTE FUNCTION "keep_report_evidence"();

-- One reservation per provider attempt of a report, next to the existing per-request count ('generate_ai').
ALTER TABLE "budget_reservations"
    ADD COLUMN "report_request_id" UUID,
    ADD COLUMN "reserved_tokens" BIGINT,
    ADD COLUMN "reserved_cost_micros" BIGINT;
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_report_fkey"
    FOREIGN KEY ("report_request_id", "scope_id") REFERENCES "report_requests"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_ai_shape_check" CHECK (
    "allowance_type" <> 'ai_attempt' OR (
        "report_request_id" IS NOT NULL AND "account_id" IS NOT NULL AND "actor_user_id" IS NOT NULL AND "attempt" >= 1 AND "lease_until" IS NOT NULL
        AND "pricing_version" IS NOT NULL AND "reserved_tokens" > 0 AND "reserved_cost_micros" > 0
    )
);
-- Collection attempts keep their request_attempts row; an AI attempt is described by its own reservation.
ALTER TABLE "budget_reservations" DROP CONSTRAINT "budget_reservations_dispatch_check";
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_dispatch_check" CHECK (
    "allowance_type" = 'ai_attempt' OR ("dispatched_at" IS NULL) = ("request_attempt_id" IS NULL)
);
CREATE UNIQUE INDEX "budget_reservations_ai_attempt_key" ON "budget_reservations" ("report_request_id", "attempt") WHERE "allowance_type" = 'ai_attempt';
