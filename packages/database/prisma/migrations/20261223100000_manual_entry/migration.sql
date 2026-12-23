-- Entering, correcting and withdrawing readings by hand (decision 0025). No table is added, so erase_scope is unchanged.
-- (No blank line follows a semicolon inside a function: the offline check reads one as the end of a statement.)

-- Shares and saves join views and reach, which had columns and no way in. A platform's own list is kept in the code
-- (packages/contracts/src/post-metrics.ts); the database only insists that a value and its description agree.
ALTER TABLE "post_snapshots"
    ADD COLUMN "shares" BIGINT,
    ADD COLUMN "saves" BIGINT,
    -- A withdrawal: it supersedes the reading taken back and holds no value, so neither counts from then on.
    ADD COLUMN "withdrawn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "post_snapshots" ADD CONSTRAINT "post_snapshots_withdrawn_check" CHECK (
    NOT "withdrawn" OR ("supersedes_snapshot_id" IS NOT NULL AND "trust" = 'SELF_REPORTED' AND "metric_metadata" = '{}'::jsonb)
);

-- Follower counts entered by hand are corrected and withdrawn the same way.
ALTER TABLE "account_snapshots"
    ADD COLUMN "supersedes_snapshot_id" UUID,
    ADD COLUMN "withdrawn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_supersedes_snapshot_id_fkey" FOREIGN KEY ("supersedes_snapshot_id") REFERENCES "account_snapshots"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_supersedes_check" CHECK ("supersedes_snapshot_id" IS NULL OR "trust" = 'SELF_REPORTED');
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_withdrawn_check" CHECK (
    NOT "withdrawn" OR ("supersedes_snapshot_id" IS NOT NULL AND "metric_metadata" = '{}'::jsonb)
);
CREATE UNIQUE INDEX "account_snapshots_supersedes_snapshot_id_key" ON "account_snapshots" ("supersedes_snapshot_id") WHERE "supersedes_snapshot_id" IS NOT NULL;

CREATE OR REPLACE FUNCTION "enforce_post_snapshot_metrics"() RETURNS trigger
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
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'shares', NEW."shares");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'saves', NEW."saves");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'clicks', NEW."clicks");
  PERFORM "enforce_metric_column"(NEW."metric_metadata", 'profile_visits', NEW."profile_visits");
  RETURN NEW;
END;
$$;

-- A changed publication time never moves past a reading that still counts. A withdrawn one does not hold it back.
CREATE OR REPLACE FUNCTION "posts_respect_account_cutoff"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  account_cutoff timestamptz;
BEGIN
  SELECT "eligible_posts_since" INTO account_cutoff FROM "scope_accounts" WHERE "id" = NEW."account_id";
  IF NEW."published_at" IS NOT NULL AND NEW."published_at" < account_cutoff THEN
    RAISE EXCEPTION 'published_at precedes eligible_posts_since';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."published_at" IS NOT NULL AND NEW."published_at" IS DISTINCT FROM OLD."published_at" AND EXISTS (
    SELECT 1 FROM "post_snapshots" s WHERE s."post_id" = NEW."id" AND s."observed_at" < NEW."published_at" AND NOT s."withdrawn"
      AND NOT EXISTS (SELECT 1 FROM "post_snapshots" later WHERE later."supersedes_snapshot_id" = s."id")
  ) THEN
    RAISE EXCEPTION 'published_at follows a stored reading' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- A name is unique among the posts an account still has. A removed or merged post keeps its name in its record and no
-- longer blocks a new one.
DROP INDEX "posts_manual_dedup_key";
CREATE UNIQUE INDEX "posts_manual_dedup_key" ON "posts" ("account_id", "manual_dedup_key") WHERE "manual_dedup_key" IS NOT NULL AND "deletion_state" = 'ACTIVE';

-- The second import format names its counts in the header. The first one stays valid. The code names its formats; the
-- database keeps the shape. 20261224100000_export_file_imports says the same, so either may run first.
ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_format_check";
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_format_check" CHECK ("format_version" ~ '^[a-z0-9]+(-[a-z0-9]+)*-v[0-9]+$' AND length("format_version") <= 64);
