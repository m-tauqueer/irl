-- OAuth attempts freeze a one-use nonce and a same-origin return path.
-- Existing baseline and phase 2 migrations are unchanged.

ALTER TABLE "oauth_attempts"
  ADD COLUMN "nonce_hash" TEXT,
  ADD COLUMN "return_path" TEXT;

UPDATE "oauth_attempts"
  SET "nonce_hash" = "state_hash", "return_path" = '/personal'
  WHERE "nonce_hash" IS NULL OR "return_path" IS NULL;

ALTER TABLE "oauth_attempts"
  ALTER COLUMN "nonce_hash" SET NOT NULL,
  ALTER COLUMN "return_path" SET NOT NULL;

ALTER TABLE "oauth_attempts"
  ADD CONSTRAINT "oauth_attempts_return_path_check"
  CHECK ("return_path" ~ '^/(personal|scopes/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(/accounts)?)$');
