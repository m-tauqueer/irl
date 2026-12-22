import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { ExportFileError } from "@ca/domain";
import {
  ExportImportRefusal, addManualObservation, commitDiscoveryPage, commitExportImport, commitImportBatch, createManualPost, createWorkspace, inspectExportFile, listPollCandidates, previewExportImport, scopeOverview,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const CUTOFF = "2026-10-07T00:00:00.000Z";
const READ = new Date("2026-10-20T12:00:00.000Z");
const NOW = new Date("2026-10-20T12:05:00.000Z");

async function recreate(databaseName: string): Promise<pg.Pool> {
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
  const pool = new pg.Pool({ connectionString: url.toString(), max: 8 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', $1)", [CUTOFF]);
  return pool;
}
async function user(pool: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}
async function account(pool: pg.Pool, scopeId: string, options: { handle?: string | null; platform?: string; verified?: boolean } = {}): Promise<string> {
  const id = randomUUID(), profile = options.verified ? randomUUID() : null;
  if (profile) await pool.query("INSERT INTO social_profiles (id, platform, identity_namespace, external_account_id, entity_type, verified_at) VALUES ($1, 'x', 'global', $2, 'profile', clock_timestamp())", [profile, profile]);
  await pool.query(
    "INSERT INTO scope_accounts (id, scope_id, social_profile_id, platform, display_handle, identity_status, connection_status, eligible_posts_since, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)",
    [id, scopeId, profile, options.platform ?? "x", options.handle === undefined ? "@Demo_Writer" : options.handle, profile ? "VERIFIED" : "UNVERIFIED", profile ? "ACTIVE" : "MANUAL_ONLY", CUTOFF],
  );
  return id;
}

// An invented file in X's layout.
const HEADER = "Post id,Date,Post text,Post Link,Impressions,Likes,Engagements,Bookmarks,Shares,New follows,Replies,Reposts,Profile visits,Detail Expands,URL Clicks,Hashtag Clicks,Permalink Clicks";
const xId = (at: string) => String(((BigInt(Date.parse(at)) - 1288834974657n) << 22n) + 7n);
const day = (at: string) => { const [week, date, month, year] = new Date(at).toUTCString().replace(",", "").split(" "); return `"${week}, ${month} ${Number(date)}, ${year}"`; };
const row = (at: string, likes = "10", text = "An invented post", handle = "Demo_Writer", impressions = "100") => `${xId(at)},${day(at)},"${text}",https://x.com/${handle}/status/${xId(at)},${impressions},${likes},15,1,0,0,2,3,4,5,0,0,0`;
const file = (...rows: string[]) => Buffer.from([HEADER, ...rows].join("\n"));
const code = (expected: string) => (error: unknown) => error instanceof ContractError && error.code === expected;
const refused = (reason: string, at?: string) => (error: unknown) => error instanceof ExportImportRefusal && error.reason === reason && (at === undefined || error.at === at);
const OLD = "2026-10-01T09:00:00.000Z", ONE = "2026-10-10T09:00:00.123Z", TWO = "2026-10-12T09:00:00.000Z", THREE = "2026-10-15T09:00:00.000Z";

async function world(name: string) {
  const pool = await recreate(name);
  const owner = await user(pool, "owner"), member = await user(pool, "member"), stranger = await user(pool, "stranger");
  const scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Imports" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  const accountId = await account(pool, scopeId);
  const target = { actorUserId: owner, scopeId, accountId };
  const preview = (bytes: Uint8Array, extra: Partial<Parameters<typeof previewExportImport>[1]> = {}) => previewExportImport(pool, { ...target, bytes, readAt: READ, now: NOW, ...extra });
  const commit = (shown: Awaited<ReturnType<typeof previewExportImport>>, extra: Partial<Parameters<typeof commitExportImport>[1]> = {}) =>
    commitExportImport(pool, { actorUserId: owner, scopeId, importId: shown.importId, expectedReadings: shown.summary.readings, expectedPosts: shown.summary.newPosts, acceptSkipped: true, now: NOW, ...extra });
  const totals = async () => (await pool.query("SELECT (SELECT count(*)::int FROM posts) AS posts, (SELECT count(*)::int FROM post_snapshots) AS readings")).rows[0];
  return { pool, owner, member, stranger, scopeId, accountId, target, preview, commit, totals };
}

test("an X file becomes posts and self-reported readings once; again it changes nothing, and a newer one adds readings", async () => {
  const { pool, owner, member, stranger, scopeId, accountId, target, preview, commit, totals } = await world("irl_export_files");
  const bytes = file(row(OLD), row(ONE, "10", "Hello <b>world</b>"), row(TWO, ""), row(THREE, "=1+1"), `,,"",https://x.com/Demo_Writer/status/undefined,1,1,1,0,0,0,0,0,0,0,0,0,0`);

  // Members and outsiders are refused; another scope's account is not found.
  for (const work of [(actorUserId: string) => inspectExportFile(pool, { ...target, actorUserId, bytes }), (actorUserId: string) => preview(bytes, { actorUserId })]) {
    await assert.rejects(() => work(member), code("INSUFFICIENT_ROLE"));
    await assert.rejects(() => work(stranger), code("FORBIDDEN_SCOPE"));
  }
  const elsewhere = (await createWorkspace(pool, { ownerUserId: owner, name: "Elsewhere" })).scopeId;
  await assert.rejects(() => preview(bytes, { scopeId: elsewhere }), code("NOT_FOUND"));

  const seen = await inspectExportFile(pool, { ...target, bytes });
  assert.deepEqual([seen.format, seen.total, seen.posts, seen.handles, seen.importable], ["x-content-csv-v1", 5, 3, ["demo_writer"], true]);
  const shown = await preview(bytes);
  assert.deepEqual([shown.summary.newPosts, shown.summary.readings, shown.summary.withMissingValues, shown.trackingSince], [2, 2, 1, CUTOFF]);
  assert.deepEqual(shown.summary.skipped.map((group) => [group.reason, group.count, group.rows.map((item) => item.row)]).sort(), [["BEFORE_TRACKING", 1, [2]], ["INVALID_COUNT", 1, [5]], ["NOT_A_POST", 1, [6]]]);
  assert.deepEqual(await totals(), { posts: 0, readings: 0 });

  await assert.rejects(() => commit(shown, { actorUserId: member }), code("INSUFFICIENT_ROLE"));
  await assert.rejects(() => commit(shown, { scopeId: elsewhere }), code("NOT_FOUND"));
  await assert.rejects(() => commit(shown, { acceptSkipped: false }), code("IMPORT_INVALID"));
  await assert.rejects(() => commit(shown, { expectedReadings: 3 }), code("CONFLICT"));
  await assert.rejects(() => commit(shown, { now: new Date(NOW.getTime() + 61 * 60_000) }), code("CONFLICT"));
  // The commit of irl's own CSV cannot store this batch in its own way.
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId, importId: shown.importId, expectedAdditions: 2, acceptExcluded: true, now: NOW }), code("CONFLICT"));
  assert.deepEqual(await totals(), { posts: 0, readings: 0 });

  // Two clicks at once store one import.
  const [first, second] = await Promise.all([commit(shown), commit(shown)]);
  assert.deepEqual(first, second);
  assert.deepEqual([first!.newPosts, first!.readings], [2, 2]);
  const posts = await pool.query("SELECT external_post_id, reported_post_id, manual_dedup_key, canonical_url, published_at, metadata_source, content_metadata FROM posts ORDER BY published_at");
  assert.deepEqual({ ...posts.rows[0], published_at: posts.rows[0].published_at.toISOString() }, {
    external_post_id: null, reported_post_id: xId(ONE), manual_dedup_key: `Hello <b>world</b> · ${xId(ONE).slice(-6)}`, canonical_url: `https://x.com/Demo_Writer/status/${xId(ONE)}`, published_at: ONE, metadata_source: "IMPORT", content_metadata: { text: "Hello <b>world</b>" },
  });
  const readings = await pool.query("SELECT likes::text, impressions::text, observed_at, collected_at, source_kind, trust, source_version, metric_metadata FROM post_snapshots ORDER BY likes NULLS LAST");
  assert.deepEqual([readings.rows[0].likes, readings.rows[0].impressions, readings.rows[0].observed_at, readings.rows[0].collected_at, readings.rows[0].source_kind, readings.rows[0].trust, readings.rows[0].source_version], ["10", "100", READ, NOW, "IMPORT", "SELF_REPORTED", "x-content-csv-v1"]);
  assert.deepEqual([readings.rows[1].likes, readings.rows[1].metric_metadata.likes], [null, { availability: "NOT_RETURNED", quality: "EXACT" }]);
  // Post text stays with the post, not in the import's summary or the activity record.
  assert.doesNotMatch(JSON.stringify((await pool.query("SELECT summary, result FROM import_batches")).rows) + JSON.stringify((await pool.query("SELECT * FROM audit_events")).rows), /Hello/);
  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, from: new Date(CUTOFF), to: NOW, knowledgeCutoffAt: NOW });
  assert.match(JSON.stringify(overview), /"100"/);

  // The same file again: nothing. The same file with another time: refused, because one file is one reading.
  const again = await preview(bytes);
  assert.deepEqual([again.summary.newPosts, again.summary.readings, again.summary.alreadyStored], [0, 0, 2]);
  await assert.rejects(() => commit(again), code("IMPORT_INVALID"));
  await assert.rejects(() => preview(bytes, { readAt: new Date(READ.getTime() - 60_000) }), refused("OTHER_READING_TIME", READ.toISOString()));

  // A different value for the same moment is shown for its row and never stored; the rest still can be.
  const clash = await preview(file(row(ONE, "11"), row(TWO, ""), row(THREE)));
  assert.deepEqual(clash.summary.skipped, [{ reason: "DIFFERENT_VALUE", count: 1, rows: [{ row: 2, column: "likes", stored: "10", file: "11" }] }]);
  assert.deepEqual([clash.summary.newPosts, clash.summary.readings, clash.summary.alreadyStored], [1, 1, 1]);

  // A newer file adds readings to the same posts.
  const later = new Date("2026-10-22T12:00:00.000Z"), soon = new Date("2026-10-22T12:05:00.000Z");
  const newer = await preview(file(row(ONE, "20"), row(TWO, "5")), { readAt: later, now: soon });
  assert.deepEqual([newer.summary.newPosts, newer.summary.readings, newer.summary.skippedRows], [0, 2, 0]);
  await commit(newer, { now: soon, acceptSkipped: false });
  assert.deepEqual(await totals(), { posts: 2, readings: 4 });
  assert.deepEqual((await pool.query("SELECT likes::text FROM post_snapshots JOIN posts ON posts.id = post_id WHERE reported_post_id = $1 ORDER BY observed_at", [xId(ONE)])).rows.map((item) => item.likes), ["10", "20"]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM collector_bindings WHERE account_id = $1 AND source_kind = 'IMPORT'", [accountId])).rows[0].n, 1);
  await pool.end();
});

test("the file must be this account's, for this platform, and read at a possible time", async () => {
  const { pool, owner, scopeId, target, preview, totals } = await world("irl_export_checks");
  const bytes = file(row(ONE), row(TWO));
  await assert.rejects(() => preview(file(row(ONE, "1", "x", "someone_else"))), (error: unknown) => refused("WRONG_ACCOUNT")(error) && (error as ExportImportRefusal).found === "someone_else");
  await assert.rejects(() => preview(file(row(ONE), row(TWO, "1", "x", "someone_else"))), refused("WRONG_ACCOUNT"));
  await assert.rejects(async () => preview(bytes, { accountId: await account(pool, scopeId, { handle: null }) }), refused("NO_HANDLE"));
  await assert.rejects(async () => preview(bytes, { accountId: await account(pool, scopeId, { platform: "linkedin" }) }), refused("WRONG_PLATFORM"));
  await assert.rejects(() => preview(bytes, { readAt: new Date(NOW.getTime() + 1000) }), refused("READING_IN_FUTURE"));
  await assert.rejects(() => preview(bytes, { readAt: new Date(Date.parse(TWO) - 1) }), refused("READING_BEFORE_POST", TWO));
  await assert.rejects(() => preview(bytes, { readAt: new Date(Number.NaN) }), code("VALIDATION_ERROR"));
  await assert.rejects(() => preview(Buffer.from("a,b\n1,2")), ExportFileError);
  // The same name as an address, in another case.
  await preview(bytes, { accountId: await account(pool, scopeId, { handle: "https://x.com/demo_writer" }) });

  // Instagram is read, but nothing of it can be stored yet.
  const instagram = await account(pool, scopeId, { platform: "instagram", handle: "demo.studio" });
  const ig = Buffer.from("Post ID,Account username,Description,Publish time,Permalink,Post type,Date,Views,Likes\n17900000000000001,demo.studio,x,10/15/2026 09:30,https://www.instagram.com/p/DP1vdMAAAAA/,IG image,Lifetime,5,1");
  const seen = await inspectExportFile(pool, { ...target, accountId: instagram, bytes: ig });
  assert.deepEqual([seen.platform, seen.importable], ["instagram", false]);
  await assert.rejects(() => preview(ig, { accountId: instagram }), refused("NOT_AVAILABLE_YET"));
  assert.deepEqual(await totals(), { posts: 0, readings: 0 });

  // Repeated previews keep one copy of the file per person and account.
  await preview(bytes); await preview(bytes); await preview(file(row(ONE)));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM import_batches WHERE requested_by_user_id = $1 AND account_id = $2", [owner, target.accountId])).rows[0].n, 1);
  await pool.end();
});

test("imports that overlap, or data that changes after the preview, never store a reading twice", async () => {
  const { pool, owner, scopeId, accountId, preview, commit, totals } = await world("irl_export_races");
  const admin = await user(pool, "admin");
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')", [scopeId, admin]);
  const bytes = file(row(ONE), row(TWO));
  // Two people preview the same file and import at the same moment.
  const [mine, theirs] = [await preview(bytes), await preview(bytes, { actorUserId: admin })];
  const results = await Promise.all([commit(mine), commit(theirs, { actorUserId: admin })]);
  assert.deepEqual(results.map((result) => result.readings).sort(), [0, 2]);
  assert.deepEqual(results.map((result) => result.alreadyStored).sort(), [0, 2]);
  assert.deepEqual(await totals(), { posts: 2, readings: 2 });

  // The same file prepared with two reading times: only one can be stored.
  const other = file(row(ONE, "12"), row(THREE)), at = (minute: number) => new Date(READ.getTime() - minute * 60_000);
  const [early, late] = [await preview(other, { readAt: at(2) }), await preview(other, { readAt: at(1), actorUserId: admin })];
  const both = await Promise.allSettled([commit(early), commit(late, { actorUserId: admin })]);
  assert.equal(both.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(both.some((result) => result.status === "rejected" && refused("OTHER_READING_TIME")(result.reason)));

  // A value typed for the same moment, and a post removed, between preview and import: all or nothing.
  const reading = new Date(READ.getTime() + 60_000);
  const pending = await preview(file(row(ONE, "30"), row(TWO, "31")), { readAt: reading });
  const post = (await pool.query("SELECT id FROM posts WHERE reported_post_id = $1", [xId(TWO)])).rows[0].id as string;
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: post, observedAt: reading.toISOString(), collectedAt: NOW.toISOString(), observationKey: "typed", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "99" }] });
  const before = await totals();
  await assert.rejects(() => commit(pending), code("CONFLICT"));
  assert.deepEqual(await totals(), before);
  await pool.query("UPDATE posts SET deletion_state = 'DELETED' WHERE id = $1", [post]);
  assert.deepEqual((await preview(file(row(TWO, "31")), { readAt: reading })).summary.skipped.map((group) => group.reason), ["POST_REMOVED"]);

  // Two posts with the same words and a name already used by hand still get names of their own.
  const same = "2026-10-16T09:00:00.000Z";
  await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: `gm · ${xId(same).slice(-6)}`, publishedAt: same });
  const twins = await preview(file(row(same, "1", "gm"), row("2026-10-17T09:00:00.000Z", "2", "gm")));
  await commit(twins);
  const names = (await pool.query("SELECT manual_dedup_key AS name FROM posts WHERE canonical_url LIKE 'https://x.com/%' AND content_metadata ->> 'text' = 'gm'")).rows.map((item) => item.name as string);
  assert.equal(new Set(names).size, 2);
  assert.ok(names.includes(`gm · ${xId(same)}`));
  await pool.end();
});

test("a post number from a file claims nothing: it reserves no identity, starts no official read and joins only the platform's own list", async () => {
  const { pool, owner, scopeId, accountId, preview, commit } = await world("irl_export_identity");
  const bytes = file(row(ONE, "10"), row(TWO, "20"));
  await commit(await preview(bytes));

  // Another scope connects the real profile and reads the same posts. Nothing is refused, shared or revealed.
  const otherScope = (await createWorkspace(pool, { ownerUserId: await user(pool, "real-owner"), name: "Real owner" })).scopeId;
  const real = await account(pool, otherScope, { verified: true });
  const discover = async (scope: string, target: string, posts: string[], cursor: string | null = null) => {
    const bindingId = randomUUID();
    await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'OFFICIAL_API', 'fixture-1', 'fixture', 'ACTIVE')", [bindingId, scope, target]);
    await commitDiscoveryPage(pool, { workerId: "worker", scopeId: scope, accountId: target, bindingId, generation: 1, pageCursor: cursor, nextCursor: null, posts: posts.map((at) => ({ externalPostId: xId(at), publishedAt: new Date(Math.floor(Date.parse(at) / 1000) * 1000), observedAt: NOW, collectedAt: NOW, observationKey: `${at}@now`, metrics: [{ name: "likes", availability: "PRESENT" as const, quality: "EXACT" as const, value: "500" }] })) });
  };
  await discover(otherScope, real, [ONE]);
  assert.deepEqual((await pool.query("SELECT account_id, external_post_id IS NOT NULL AS official, reported_post_id IS NOT NULL AS stated FROM posts WHERE COALESCE(external_post_id, reported_post_id) = $1 ORDER BY official", [xId(ONE)])).rows,
    [{ account_id: accountId, official: false, stated: true }, { account_id: real, official: true, stated: false }]);
  // A stated number is never polled, so nobody can spend the allowance on, or get official counts for, someone else's post.
  assert.deepEqual(await listPollCandidates(pool, { scopeId, accountId, now: NOW, maxPostAgeMs: 90 * 86_400_000 }), []);

  // In the verified account, a file adds readings to the official post instead of a second post.
  const second = await previewExportImport(pool, { actorUserId: (await pool.query("SELECT user_id FROM memberships WHERE scope_id = $1", [otherScope])).rows[0].user_id, scopeId: otherScope, accountId: real, bytes, readAt: READ, now: NOW });
  assert.deepEqual([second.summary.newPosts, second.summary.readings], [1, 2]);
  await commitExportImport(pool, { actorUserId: (await pool.query("SELECT user_id FROM memberships WHERE scope_id = $1", [otherScope])).rows[0].user_id, scopeId: otherScope, importId: second.importId, expectedPosts: 1, expectedReadings: 2, acceptSkipped: true, now: NOW });
  const mixed = await pool.query("SELECT trust, likes::text FROM post_snapshots JOIN posts ON posts.id = post_id WHERE posts.account_id = $1 AND external_post_id = $2 ORDER BY observed_at", [real, xId(ONE)]);
  assert.deepEqual(mixed.rows, [{ trust: "SELF_REPORTED", likes: "10" }, { trust: "API_VERIFIED", likes: "500" }]);

  // When the platform itself lists the second post for this verified account, the imported row takes the official number.
  await pool.query("UPDATE scope_accounts SET discovery_checkpoint = NULL WHERE id = $1", [real]);
  await pool.query("UPDATE collector_bindings SET superseded_at = clock_timestamp() WHERE account_id = $1 AND source_kind = 'OFFICIAL_API'", [real]);
  await pool.query("DELETE FROM post_snapshots WHERE source_kind = 'OFFICIAL_API'");
  await pool.query("DELETE FROM collection_runs WHERE trigger = 'DISCOVERY'");
  await discover(otherScope, real, [ONE, TWO]);
  const joined = await pool.query("SELECT external_post_id, reported_post_id, published_at, (SELECT array_agg(trust::text ORDER BY observed_at) FROM post_snapshots WHERE post_id = posts.id) AS trusts FROM posts WHERE account_id = $1 ORDER BY published_at", [real]);
  assert.deepEqual(joined.rows.map((item) => [item.external_post_id, item.reported_post_id, item.trusts]), [[xId(ONE), null, ["SELF_REPORTED", "API_VERIFIED"]], [xId(TWO), xId(TWO), ["SELF_REPORTED", "API_VERIFIED"]]]);
  // The first scope's own posts did not change.
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM posts WHERE account_id = $1 AND external_post_id IS NULL", [accountId])).rows[0].n, 2);

  // A post later verified as another number no longer answers to the stated one.
  await pool.query("UPDATE posts SET external_post_id = 'verified-other' WHERE account_id = $1 AND reported_post_id = $2", [accountId, xId(ONE)]);
  await pool.query("DELETE FROM import_batches WHERE account_id = $1", [accountId]);
  const after = await previewExportImport(pool, { actorUserId: owner, scopeId, accountId, bytes: file(row(ONE, "10")), readAt: new Date(READ.getTime() + 1000), now: NOW });
  assert.deepEqual([after.summary.newPosts, after.summary.readings], [1, 1]);
  await pool.end();
});

test("a year of heavy posting is previewed and stored whole, with a bounded answer", async () => {
  const { pool, preview, commit, totals } = await world("irl_export_volume");
  const start = Date.parse(CUTOFF);
  const count = 9_000;
  const bytes = file(...Array.from({ length: count }, (_, index) => row(new Date(start + index * 120_000).toISOString(), String(index), "文".repeat(80))));
  const started = Date.now();
  const shown = await preview(bytes);
  assert.equal(shown.summary.readings, count);
  assert.ok(JSON.stringify(shown).length < 100_000);
  const previewed = Date.now();
  await commit(shown);
  assert.deepEqual(await totals(), { posts: count, readings: count });
  const seconds = (Date.now() - started) / 1000;
  // Reported, not asserted: a time limit would only test how busy the machine is.
  const size = (await pool.query("SELECT pg_column_size(rows) AS bytes FROM import_batches")).rows[0].bytes;
  console.log(`# ${bytes.length} bytes, ${count} rows: preview ${((previewed - started) / 1000).toFixed(1)} s, commit ${(seconds - (previewed - started) / 1000).toFixed(1)} s, stored preview ${size} bytes`);
  await pool.end();
});
