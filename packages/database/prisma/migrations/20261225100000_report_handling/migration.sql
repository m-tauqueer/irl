-- Deleting one stored report (decision 0029).
-- The report row goes. Its request stays without the evidence, because the usage rows that count towards the spending
-- limits refer to it. DELETED is final: the row can no longer meet the rule for any other state.
ALTER TABLE "report_requests"
    ALTER COLUMN "evidence" DROP NOT NULL,
    ALTER COLUMN "evidence_hash" DROP NOT NULL,
    ALTER COLUMN "cache_key" DROP NOT NULL;
ALTER TABLE "report_requests" DROP CONSTRAINT "report_requests_state_check";
ALTER TABLE "report_requests" ADD CONSTRAINT "report_requests_state_check" CHECK ("state" IN ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'DELETED'));
ALTER TABLE "report_requests" ADD CONSTRAINT "report_requests_deleted_check" CHECK (
    ("state" = 'DELETED') = ("evidence" IS NULL) AND ("state" = 'DELETED') = ("evidence_hash" IS NULL) AND ("state" = 'DELETED') = ("cache_key" IS NULL)
);

-- Evidence still never changes. The one exception is its removal together with the report.
DROP TRIGGER "report_requests_evidence_immutable" ON "report_requests";
CREATE TRIGGER "report_requests_evidence_immutable" BEFORE UPDATE OF "scope_id", "account_id", "requested_by_user_id", "subject", "subject_id", "account_generation", "as_of", "knowledge_cutoff_at", "evidence", "evidence_hash", "cache_key", "provider", "model"
    ON "report_requests" FOR EACH ROW WHEN (NOT (
        OLD."state" = 'READY' AND NEW."state" = 'DELETED'
        AND (NEW."scope_id", NEW."account_id", NEW."requested_by_user_id", NEW."subject", NEW."subject_id", NEW."account_generation", NEW."as_of", NEW."knowledge_cutoff_at", NEW."provider", NEW."model")
          = (OLD."scope_id", OLD."account_id", OLD."requested_by_user_id", OLD."subject", OLD."subject_id", OLD."account_generation", OLD."as_of", OLD."knowledge_cutoff_at", OLD."provider", OLD."model")
    )) EXECUTE FUNCTION "keep_report_evidence"();
