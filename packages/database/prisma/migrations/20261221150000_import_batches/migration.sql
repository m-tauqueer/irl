-- P04.S04.T02: a reviewed import preview, then one atomic commit of exactly what was previewed.
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "format_version" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "state" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "result" JSONB,
    "committed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "committed_at" TIMESTAMPTZ(3),

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_batches_state_check" CHECK ("state" IN ('PREVIEWED', 'COMMITTED')),
    CONSTRAINT "import_batches_format_check" CHECK ("format_version" IN ('irl-import-csv-v1')),
    CONSTRAINT "import_batches_committed_check" CHECK (("state" = 'COMMITTED') = ("committed_at" IS NOT NULL AND "result" IS NOT NULL)),
    CONSTRAINT "import_batches_account_fkey" FOREIGN KEY ("account_id", "scope_id") REFERENCES "scope_accounts"("id", "scope_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "import_batches_requester_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "import_batches_committer_fkey" FOREIGN KEY ("committed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "import_batches_scope_created_idx" ON "import_batches" ("scope_id", "created_at");
