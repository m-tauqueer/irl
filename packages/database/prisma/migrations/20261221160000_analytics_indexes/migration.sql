-- P05.S03.T01: indexes for the bounded analytics queries, chosen from measured plans (docs/evidence/p05.md).
-- Operations: these are built inside the migration transaction (not CONCURRENTLY), so writes to posts and
-- post_snapshots wait during the build; on a large existing installation, apply during a quiet period.
-- The partial index is not expressible in schema.prisma; a generated `prisma migrate diff` may propose dropping it.
-- Effective-revision checks look up corrections by the snapshot they supersede; most rows supersede nothing.
CREATE INDEX "post_snapshots_supersedes_snapshot_id_idx" ON "post_snapshots" ("supersedes_snapshot_id") WHERE "supersedes_snapshot_id" IS NOT NULL;
-- Posts selected by scope and publication window, newest first with an id tie-break (overview and keyset pages).
CREATE INDEX "posts_scope_id_published_at_id_idx" ON "posts" ("scope_id", "published_at", "id");
-- Posts observed inside a window (overview window change).
CREATE INDEX "post_snapshots_scope_id_observed_at_idx" ON "post_snapshots" ("scope_id", "observed_at");
