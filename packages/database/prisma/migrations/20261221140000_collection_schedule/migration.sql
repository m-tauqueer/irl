-- P04.S03: durable, restart-safe collection schedule and run health.
-- One row per account and purpose. The next run survives restarts; a missed run is planned once, not backfilled.
CREATE TABLE "collection_schedules" (
    "account_id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "next_run_at" TIMESTAMPTZ(3) NOT NULL,
    "last_planned_at" TIMESTAMPTZ(3),
    "last_operation_id" TEXT,
    "last_outcome" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_schedules_pkey" PRIMARY KEY ("account_id", "purpose"),
    CONSTRAINT "collection_schedules_purpose_check" CHECK ("purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS')),
    CONSTRAINT "collection_schedules_account_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "collection_schedules_due_idx" ON "collection_schedules" ("next_run_at");

-- A collection run records the purpose it served, so attempt and success freshness can be reported per purpose.
ALTER TABLE "collection_runs" ADD COLUMN "purpose" TEXT;
ALTER TABLE "collection_runs" ADD CONSTRAINT "collection_runs_purpose_check" CHECK ("purpose" IS NULL OR "purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS'));
CREATE INDEX "collection_runs_account_purpose_idx" ON "collection_runs" ("account_id", "purpose", "started_at");
