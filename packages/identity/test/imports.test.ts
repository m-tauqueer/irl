import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { IMPORT_FORMAT, addManualObservation, commitImportBatch, createManualPost, createWorkspace, parseImportCount, parseImportCsv, parseImportInstant, postSeries, previewImportBatch } from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_imports";
const NOW = new Date("2026-11-01T00:00:00.000Z");

function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(): Promise<pg.Pool> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) },
    stdio: "pipe",
  });
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 8 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-10-07T00:00:00.000Z')");
  return pool;
}

async function user(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

async function manualAccount(pool: pg.Pool, scopeId: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'x', 'manual', 'UNVERIFIED', 'MANUAL_ONLY', '2026-10-07T00:00:00.000Z')",
    [id, scopeId],
  );
  return id;
}

function rejects(code: string) {
  return (error: unknown) => error instanceof ContractError && error.code === code;
}

const HEADER = "post_id,observed_at,observation_key,likes,replies,reposts,impressions";

test("CSV parsing keeps quoted values literal and refuses stray quotes", () => {
  assert.deepEqual(parseImportCsv("a,\"b,c\",\"=SUM(1)\"\r\n\"x\"\"y\",,\n"), [["a", "b,c", "=SUM(1)"], ["x\"y", "", ""]]);
  assert.throws(() => parseImportCsv("a,b\"c\n"), rejects("IMPORT_INVALID"));
  assert.throws(() => parseImportCsv("\"open,field\n"), rejects("IMPORT_INVALID"));
  for (const value of ["2026-02-30T10:00Z", "2026-02-29T10:00Z", "2026-10-10T24:00Z", "2026-13-01T00:00Z", "2026-10-10T10:60Z", "2026-10-10T10:00+24:00", "2026-10-10 10:00Z"]) assert.equal(parseImportInstant(value), null, value);
  assert.equal(parseImportInstant("2028-02-29T10:00:00.5+05:30")?.toISOString(), "2028-02-29T04:30:00.500Z");
  assert.deepEqual(parseImportCount("1.2k", "likes"), { name: "likes", availability: "PRESENT", quality: "APPROXIMATE", display: "1.2K" });
});

test("import preview separates additions from excluded rows, and one atomic commit is replay-safe and scoped", async () => {
  const pool = await recreate();
  const owner = await user(pool, "owner");
  const admin = await user(pool, "admin");
  const member = await user(pool, "member");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Imports" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE'), ($1, $3, 'MEMBER', 'ACTIVE')", [scopeId, admin, member]);
  const accountId = await manualAccount(pool, scopeId);
  const post = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "p1", publishedAt: "2026-10-10T09:00:00.000Z" })).postId;
  const second = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "p2", publishedAt: "2026-10-12T09:00:00.000Z" })).postId;
  const undated = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "p3" })).postId;
  const otherScope = (await createWorkspace(pool, { ownerUserId: owner, name: "Other" })).scopeId;
  const otherAccount = await manualAccount(pool, otherScope);
  const foreign = (await createManualPost(pool, { actorUserId: owner, scopeId: otherScope, accountId: otherAccount, dedupKey: "f1", publishedAt: "2026-10-10T09:00:00.000Z" })).postId;

  const csv = [
    HEADER,
    `${post},2026-10-10T10:00:00Z,r1,12,0,,`,              // row 2: exact, exact zero, two missing
    `${post},2026-10-10T12:30:00Z,r2,1.2K,3,1,900`,       // row 3: approximate likes
    `${second},2026-10-12T10:00:00+02:00,r3,5,,,`,         // row 4: before publication (08:00Z)
    `${foreign},2026-10-10T10:00:00Z,r4,1,,,`,             // row 5: another scope's post
    `${post},,r5,1,,,`,                                    // row 6: unknown observation time
    `${post},2026-12-01T00:00:00Z,r6,1,,,`,                // row 7: future
    `${post},2026-10-10T13:00:00Z,r7,-3,,,`,               // row 8: negative count
    `${post},2026-10-10T13:00:00Z,r8,1.5,,,`,              // row 9: a decimal is not an exact count
    `${post},2026-10-10T10:00:00Z,r1,12,0,,`,              // row 10: duplicate key in the file
    `${post},2026-10-10T14:00:00Z,r9,,,,`,                 // row 11: no values at all
    `${undated},2026-10-10T14:00:00Z,r10,1,,,`,            // row 12: post publication unknown
    `${post},2026-10-10T14:00:00Z,r11,1`,                  // row 13: wrong column count
    `not-a-uuid,2026-10-10T14:00:00Z,r12,1,,,`,            // row 14: not an id
    `${second},2026-10-12T10:00:00Z,"r13",7,,,`,           // row 15: valid, quoted key
    `${post},2026-10-32T10:00:00Z,r14,1,,,`,               // row 16: impossible date, not rolled over
    `${post},2026-10-10T24:00:00Z,r15,1,,,`,               // row 17: hour 24, not rolled over
    `${post},2026-10-10T10:00:00Z,r16,13,,,`,              // row 18: a second reading at row 2's instant
  ].join("\n");
  const preview = (actorUserId: string, content = csv, now = NOW) => previewImportBatch(pool, { actorUserId, scopeId, accountId, format: IMPORT_FORMAT, content, now });

  await assert.rejects(() => preview(member), rejects("INSUFFICIENT_ROLE"));
  const reviewed = await preview(admin);
  assert.equal(reviewed.summary.total, 17);
  assert.equal(reviewed.summary.additions, 3);
  assert.equal(reviewed.summary.approximateRows, 1);
  assert.equal(reviewed.summary.rowsWithMissingValues, 2);
  assert.deepEqual(reviewed.summary.excluded.map((item) => [item.row, item.reason]), [
    [4, "BEFORE_PUBLICATION"], [5, "UNKNOWN_POST"], [6, "MISSING_OBSERVED_AT"], [7, "FUTURE_OBSERVED_AT"], [8, "INVALID_METRIC"],
    [9, "INVALID_METRIC"], [10, "DUPLICATE_IN_FILE"], [11, "NO_METRICS"], [12, "UNKNOWN_PUBLICATION"], [13, "COLUMN_COUNT"], [14, "UNKNOWN_POST"],
    [16, "INVALID_OBSERVED_AT"], [17, "INVALID_OBSERVED_AT"], [18, "DUPLICATE_IN_FILE"],
  ]);
  assert.deepEqual(reviewed.additions.map((row) => row.values), [
    { likes: "12", replies: "0", reposts: null, impressions: null },
    { likes: "1.2K", replies: "3", reposts: "1", impressions: "900" },
    { likes: "7", replies: null, reposts: null, impressions: null },
  ]);
  // A preview stores only the reviewed batch, never an observation. Another scope's account is not found.
  await assert.rejects(() => previewImportBatch(pool, { actorUserId: owner, scopeId, accountId: otherAccount, format: IMPORT_FORMAT, content: csv, now: NOW }), rejects("NOT_FOUND"));
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count, 0);

  // Commit needs the reviewed count and an explicit acceptance of excluded rows; members cannot commit.
  const commit = (actorUserId: string, extra: Partial<Parameters<typeof commitImportBatch>[1]> = {}) =>
    commitImportBatch(pool, { actorUserId, scopeId, importId: reviewed.importId, expectedAdditions: 3, acceptExcluded: true, now: new Date(NOW.getTime() + 60_000), ...extra });
  await assert.rejects(() => commit(member), rejects("INSUFFICIENT_ROLE"));
  await assert.rejects(() => commit(admin, { acceptExcluded: false }), rejects("IMPORT_INVALID"));
  await assert.rejects(() => commit(admin, { expectedAdditions: 4 }), rejects("CONFLICT"));
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId: otherScope, importId: reviewed.importId, expectedAdditions: 3, acceptExcluded: true }), rejects("NOT_FOUND"));
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count, 0);

  const results = await Promise.all([commit(admin), commit(owner)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].inserted, 3);
  const rows = await pool.query(
    "SELECT observed_at, collected_at, likes::text, replies::text, reposts::text, quality, source_kind, trust, source_version, metric_metadata FROM post_snapshots WHERE post_id = $1 ORDER BY observed_at",
    [post],
  );
  assert.deepEqual(rows.rows.map((row) => [row.observed_at.toISOString(), row.likes, row.replies, row.reposts, row.quality, row.source_kind, row.trust, row.source_version]), [
    ["2026-10-10T10:00:00.000Z", "12", "0", null, "EXACT", "IMPORT", "SELF_REPORTED", IMPORT_FORMAT],
    ["2026-10-10T12:30:00.000Z", null, "3", "1", "APPROXIMATE", "IMPORT", "SELF_REPORTED", IMPORT_FORMAT],
  ]);
  // Ingestion time is the commit time; a blank stays missing, never zero; an approximate value keeps its display.
  assert.equal(rows.rows[0].collected_at.toISOString(), new Date(NOW.getTime() + 60_000).toISOString());
  assert.deepEqual(rows.rows[0].metric_metadata.reposts, { availability: "NOT_RETURNED", quality: "EXACT" });
  assert.deepEqual(rows.rows[1].metric_metadata.likes, { availability: "PRESENT", quality: "APPROXIMATE", display: "1.2K" });
  const series = await postSeries(pool, { actorUserId: member, scopeId, postId: post });
  assert.deepEqual(series.map((point) => [point.observedAt, point.likes, point.display]), [["2026-10-10T10:00:00.000Z", "12", null], ["2026-10-10T12:30:00.000Z", null, "1.2K"]]);
  const audit = await pool.query("SELECT action, target_ids FROM audit_events WHERE scope_id = $1 AND action = 'import.commit'", [scopeId]);
  assert.equal(audit.rows.length, 1);
  const run = await pool.query("SELECT trigger, actor_user_id, checkpoints FROM collection_runs WHERE id = $1", [results[0].runId]);
  assert.deepEqual([run.rows[0].trigger, run.rows[0].checkpoints.importId], ["IMPORT", reviewed.importId]);

  // Re-importing the same file finds the rows already stored and has nothing to add.
  const again = await preview(owner, csv, new Date(NOW.getTime() + 120_000));
  assert.equal(again.summary.additions, 0);
  assert.equal(again.summary.alreadyImported, 3);
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId, importId: again.importId, expectedAdditions: 0, acceptExcluded: true, now: new Date(NOW.getTime() + 180_000) }), rejects("IMPORT_INVALID"));
  // The same key with a different value conflicts with the stored observation rather than replacing it.
  const changed = await preview(owner, `${HEADER}\n${post},2026-10-10T10:00:00Z,r1,13,0,,`, new Date(NOW.getTime() + 120_000));
  assert.deepEqual(changed.summary.excluded, [{ row: 2, reason: "CONFLICTS_WITH_STORED" }]);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count, 3);

  // An import never matches a hand-entered observation with the same key: lineage stays separate.
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: post, observedAt: "2026-10-10T16:00:00Z", collectedAt: "2026-10-10T16:00:01Z", observationKey: "m1", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "2" }] });
  // At the same time it would contradict that reading, so it is left out and named; at another time it is added.
  const sameTime = await preview(owner, `${HEADER}\n${post},2026-10-10T16:00:00Z,m1,2,,,`, new Date(NOW.getTime() + 120_000));
  assert.deepEqual(sameTime.summary.excluded, [{ row: 2, reason: "READING_EXISTS" }]);
  const sameKey = await preview(owner, `${HEADER}\n${post},2026-10-10T17:00:00Z,m1,2,,,`, new Date(NOW.getTime() + 120_000));
  assert.deepEqual([sameKey.summary.additions, sameKey.summary.alreadyImported], [1, 0]);
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: sameKey.importId, expectedAdditions: 1, acceptExcluded: false, now: new Date(NOW.getTime() + 150_000) });
  const lineage = await pool.query("SELECT source_kind FROM post_snapshots WHERE post_id = $1 AND observed_at >= '2026-10-10T16:00:00Z' ORDER BY source_kind::text", [post]);
  assert.deepEqual(lineage.rows.map((row) => row.source_kind), ["IMPORT", "MANUAL"]);

  // A post deleted after preview fails the whole commit; nothing is written.
  const pending = await preview(owner, `${HEADER}\n${post},2026-10-10T15:00:00Z,r20,20,,,\n${second},2026-10-12T15:00:00Z,r21,8,,,`, new Date(NOW.getTime() + 120_000));
  await pool.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1", [second]);
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId, importId: pending.importId, expectedAdditions: 2, acceptExcluded: false, now: new Date(NOW.getTime() + 180_000) }), rejects("CONFLICT"));
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM post_snapshots")).rows[0].count, 5);
  assert.equal((await pool.query("SELECT state FROM import_batches WHERE id = $1", [pending.importId])).rows[0].state, "PREVIEWED");
  // An expired preview cannot be committed.
  await pool.query("UPDATE posts SET deletion_state = 'ACTIVE' WHERE id = $1", [second]);
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId, importId: pending.importId, expectedAdditions: 2, acceptExcluded: false, now: new Date(NOW.getTime() + 2 * 60 * 60 * 1000) }), rejects("CONFLICT"));
  await pool.end();
});

test("imports are bounded and versioned, and a Personal owner may import into their own scope", async () => {
  const pool = await recreate();
  const owner = await user(pool, "personal");
  const scopeId = randomUUID();
  await pool.query("INSERT INTO scopes (id, kind, personal_owner_user_id) VALUES ($1, 'PERSONAL', $2)", [scopeId, owner]);
  const accountId = await manualAccount(pool, scopeId);
  const post = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "p1", publishedAt: "2026-10-10T09:00:00.000Z" })).postId;
  const preview = (content: unknown, format: unknown = IMPORT_FORMAT) => previewImportBatch(pool, { actorUserId: owner, scopeId, accountId, format, content, now: NOW });
  const row = `${post},2026-10-10T10:00:00Z,k,1,,,`;
  await assert.rejects(() => preview(`${HEADER}\n${row}`, "irl-import-csv-v0"), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview(`${HEADER},extra\n${row},x`), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview("post_id,observed_at,observation_key,likes,replies,reposts\nx,y,z,1,,"), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview(HEADER), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview(`${HEADER}\n${Array.from({ length: 1001 }, (_, index) => `${post},2026-10-10T10:00:00Z,k${index},1,,,`).join("\n")}`), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview(`${HEADER}\n${row}\n${"x".repeat(256 * 1024)}`), rejects("IMPORT_INVALID"));
  await assert.rejects(() => preview({ rows: [] }), rejects("IMPORT_INVALID"));
  // Column order may vary; a byte-order mark and CRLF line endings are accepted.
  const shuffled = await preview(`\uFEFFimpressions,likes,replies,reposts,observation_key,observed_at,post_id\r\n,4,,,k,2026-10-10T10:00:00Z,${post}\r\n`);
  assert.equal(shuffled.summary.additions, 1);
  const committed = await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: shuffled.importId, expectedAdditions: 1, acceptExcluded: false, now: NOW });
  assert.equal(committed.inserted, 1);
  await pool.end();
});
