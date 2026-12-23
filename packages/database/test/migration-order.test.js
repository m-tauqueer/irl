import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const directory = new URL("../prisma/migrations/", import.meta.url);
const ENTRY = "20261223100000_manual_entry", FILES = "20261224100000_export_file_imports";
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

// Two branches wrote these, and both replace the check on import formats. A database that already holds data must end
// up the same whichever arrives first.
test("the entry and file import migrations work on stored data in either order", async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const ends = [];
  try {
    for (const [index, order] of [[ENTRY, FILES], [FILES, ENTRY]].entries()) {
      const name = `irl_migration_order_${index}`, url = new URL(adminUrl);
      url.pathname = `/${name}`;
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${name}"`);
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try {
        const apply = (migration) => client.query(readFileSync(new URL(`${migration}/migration.sql`, directory), "utf8"));
        for (const migration of readdirSync(directory).filter((item) => /^\d{14}_/.test(item) && item < ENTRY).sort()) await apply(migration);
        await client.query(`
          INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ('${id(1)}', 'i', 's', 'a@example.com', 'example.com');
          INSERT INTO scopes (id, kind, workspace_name) VALUES ('${id(2)}', 'WORKSPACE', 'One');
          INSERT INTO memberships (scope_id, user_id, role, status) VALUES ('${id(2)}', '${id(1)}', 'OWNER', 'ACTIVE');
          INSERT INTO scope_accounts (id, scope_id, platform, identity_status, connection_status, eligible_posts_since) VALUES ('${id(3)}', '${id(2)}', 'x', 'UNVERIFIED', 'MANUAL_ONLY', '2026-01-01');
          INSERT INTO posts (id, scope_id, account_id, external_post_id, manual_dedup_key, published_at, discovered_at, metadata_source) VALUES ('${id(4)}', '${id(2)}', '${id(3)}', '99', 'kept', '2026-02-01', '2026-02-01', 'MANUAL');`);
        const batch = (number, format) => client.query("INSERT INTO import_batches (id, scope_id, account_id, format_version, content_hash, requested_by_user_id, state, rows, summary, expires_at) VALUES ($1, $2, $3, $4, 'h', $5, 'PREVIEWED', '[]', '{}', now())", [id(number), id(2), id(3), format, id(1)]);
        await batch(10, "irl-import-csv-v1");
        await apply(order[0]);
        // Rows of the format the first one brings are there when the second one arrives.
        await batch(11, order[0] === FILES ? "x-content-csv-v1" : "irl-import-csv-v2");
        await apply(order[1]);
        for (const [offset, format] of ["irl-import-csv-v1", "irl-import-csv-v2", "x-content-csv-v1", "instagram-content-csv-v1", "linkedin-post-xlsx-v1", "linkedin-aggregate-xlsx-v1"].entries()) await batch(20 + offset, format);
        await assert.rejects(() => batch(30, "Anything Else"), { code: "23514" });
        ends.push((await client.query(`SELECT conrelid::regclass::text AS place, conname AS name, pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE connamespace = 'public'::regnamespace
          UNION ALL SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' UNION ALL SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'
          UNION ALL SELECT 'function', proname, md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1, 2, 3`)).rows);
      } finally { await client.end(); await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); }
    }
  } finally { await admin.end(); }
  assert.deepEqual(ends[0], ends[1]);
});
