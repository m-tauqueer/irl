-- Files a platform gives to a creator (decision 0027).

-- The post number a file states. It is a claim, so it is kept apart from external_post_id, which only the platform's own
-- answers and verified authorship may set: polling, official readings and ownership never use this column. It is unique
-- per account only, so another account or scope can hold the same number and learns nothing about this one.
ALTER TABLE "posts" ADD COLUMN "reported_post_id" TEXT;
CREATE UNIQUE INDEX "posts_reported_id_key" ON "posts" ("account_id", "reported_post_id") WHERE "reported_post_id" IS NOT NULL;

-- Each reader names and checks its own format version. The database keeps the shape, so a new format needs no migration
-- and two branches that add one do not undo each other's list.
ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_format_check";
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_format_check" CHECK ("format_version" ~ '^[a-z0-9]+(-[a-z0-9]+)*-v[0-9]+$' AND length("format_version") <= 64);
