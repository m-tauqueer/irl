import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import test from "node:test";
import pg from "pg";
import { ContractError } from "@ca/contracts";
import { ExportFileError, fixtureIdentityEvidence } from "@ca/domain";
import {
  ExportImportRefusal, addManualObservation, beginOAuthAttempt, commitDiscoveryPage, commitExportImport, commitImportBatch, correctPostReading, createManualPost, createWorkspace, credentialKeyring, decideAccountReview, inspectExportFile, listImports, listPollCandidates,
  listScopePosts, loadReportEvidence, previewExportImport, removeManualPost, saveXLogin, scopeOverview, undoImport, upgradeManualAccount, withdrawPostReading,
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
  assert.deepEqual([seen.format, seen.total, seen.posts, seen.handles, seen.accountUnnamed], ["x-content-csv-v1", 5, 3, ["demo_writer"], false]);
  const shown = await preview(bytes);
  assert.deepEqual([shown.summary.newPosts, shown.summary.readings, shown.summary.withMissingValues, shown.summary.olderPosts, shown.trackingSince], [3, 3, 1, 1, CUTOFF]);
  assert.deepEqual(shown.summary.skipped.map((group) => [group.reason, group.count, group.rows.map((item) => item.row)]).sort(), [["INVALID_COUNT", 1, [5]], ["NOT_A_POST", 1, [6]]]);
  assert.deepEqual(await totals(), { posts: 0, readings: 0 });

  await assert.rejects(() => commit(shown, { actorUserId: member }), code("INSUFFICIENT_ROLE"));
  await assert.rejects(() => commit(shown, { scopeId: elsewhere }), code("NOT_FOUND"));
  await assert.rejects(() => commit(shown, { acceptSkipped: false }), code("IMPORT_INVALID"));
  await assert.rejects(() => commit(shown, { expectedReadings: 4 }), code("CONFLICT"));
  await assert.rejects(() => commit(shown, { now: new Date(NOW.getTime() + 61 * 60_000) }), code("CONFLICT"));
  // The commit of irl's own CSV cannot store this batch in its own way.
  await assert.rejects(() => commitImportBatch(pool, { actorUserId: owner, scopeId, importId: shown.importId, expectedAdditions: 3, acceptExcluded: true, now: NOW }), code("CONFLICT"));
  assert.deepEqual(await totals(), { posts: 0, readings: 0 });

  // Two clicks at once store one import.
  const [first, second] = await Promise.all([commit(shown), commit(shown)]);
  assert.deepEqual(first, second);
  assert.deepEqual([first!.newPosts, first!.readings], [3, 3]);
  const posts = await pool.query("SELECT external_post_id, reported_post_id, manual_dedup_key, canonical_url, published_at, metadata_source, content_metadata FROM posts WHERE published_at >= $1 ORDER BY published_at", [CUTOFF]);
  assert.deepEqual({ ...posts.rows[0], published_at: posts.rows[0].published_at.toISOString() }, {
    external_post_id: null, reported_post_id: xId(ONE), manual_dedup_key: `Hello <b>world</b> · ${xId(ONE).slice(-6)}`, canonical_url: `https://x.com/Demo_Writer/status/${xId(ONE)}`, published_at: ONE, metadata_source: "IMPORT", content_metadata: { importId: shown.importId, text: "Hello <b>world</b>" },
  });
  // The posts hold the text; the committed batch keeps no copy of the file.
  assert.deepEqual((await pool.query("SELECT rows FROM import_batches WHERE id = $1", [shown.importId])).rows, [{ rows: [] }]);
  const readings = await pool.query("SELECT likes::text, impressions::text, observed_at, collected_at, source_kind, trust, source_version, metric_metadata FROM post_snapshots WHERE post_id IN (SELECT id FROM posts WHERE published_at >= $1) ORDER BY likes NULLS LAST", [CUTOFF]);
  assert.deepEqual([readings.rows[0].likes, readings.rows[0].impressions, readings.rows[0].observed_at, readings.rows[0].collected_at, readings.rows[0].source_kind, readings.rows[0].trust, readings.rows[0].source_version], ["10", "100", READ, NOW, "IMPORT", "SELF_REPORTED", "x-content-csv-v1"]);
  assert.deepEqual([readings.rows[1].likes, readings.rows[1].metric_metadata.likes], [null, { availability: "NOT_RETURNED", quality: "EXACT" }]);
  // Post text stays with the post, not in the import's summary or the activity record.
  assert.doesNotMatch(JSON.stringify((await pool.query("SELECT summary, result FROM import_batches")).rows) + JSON.stringify((await pool.query("SELECT * FROM audit_events")).rows), /Hello/);
  const overview = await scopeOverview(pool, { actorUserId: owner, scopeId, from: new Date(CUTOFF), to: NOW, knowledgeCutoffAt: NOW });
  assert.match(JSON.stringify(overview), /"100"/);

  // The same file again: nothing. The same file with another time: refused, because one file is one reading.
  const again = await preview(bytes);
  assert.deepEqual([again.summary.newPosts, again.summary.readings, again.summary.alreadyStored], [0, 0, 3]);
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
  assert.deepEqual(await totals(), { posts: 3, readings: 5 });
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

  // An account that is being removed takes nothing more.
  const leaving = await account(pool, scopeId);
  await pool.query("UPDATE scope_accounts SET connection_status = 'DELETING' WHERE id = $1", [leaving]);
  await assert.rejects(() => preview(bytes, { accountId: leaving }), code("NOT_FOUND"));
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
  const realOwner = await user(pool, "real-owner");
  const otherScope = (await createWorkspace(pool, { ownerUserId: realOwner, name: "Real owner" })).scopeId;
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
  // An older post takes its official number, so it is one post, and is still never read: not when found, not later.
  const now = new Date(NOW.getTime() + 60_000);
  const old = await previewExportImport(pool, { actorUserId: realOwner, scopeId: otherScope, accountId: real, bytes: file(row(OLD, "3")), readAt: READ, now });
  assert.deepEqual([old.summary.readings, old.summary.olderPosts], [1, 1]);
  await commitExportImport(pool, { actorUserId: realOwner, scopeId: otherScope, importId: old.importId, expectedPosts: 1, expectedReadings: 1, acceptSkipped: false, now });
  for (const publishedAt of [null, new Date(OLD)]) {
    await pool.query("UPDATE scope_accounts SET discovery_checkpoint = NULL WHERE id = $1", [real]);
    await pool.query("DELETE FROM collection_runs WHERE trigger = 'DISCOVERY' AND id NOT IN (SELECT collection_run_id FROM post_snapshots)");
    await pool.query("UPDATE collection_runs SET idempotency_key = id::text WHERE trigger = 'DISCOVERY'");
    const binding = (await pool.query("SELECT id FROM collector_bindings WHERE account_id = $1 AND source_kind = 'OFFICIAL_API' AND superseded_at IS NULL", [real])).rows[0].id as string;
    const page = await commitDiscoveryPage(pool, { workerId: "worker", scopeId: otherScope, accountId: real, bindingId: binding, generation: 1, pageCursor: null, nextCursor: null,
      posts: [{ externalPostId: xId(OLD), publishedAt, observedAt: now, collectedAt: now, observationKey: `old-${String(publishedAt)}`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "9" }] }] });
    assert.deepEqual([page.postIds, page.skippedBeforeCutoff], [[], 1]);
  }
  assert.deepEqual((await pool.query("SELECT external_post_id AS n, (SELECT array_agg(trust::text) FROM post_snapshots WHERE post_id = posts.id) AS trusts FROM posts WHERE account_id = $1 AND published_at < $2", [real, CUTOFF])).rows, [{ n: xId(OLD), trusts: ["SELF_REPORTED"] }]);
  assert.deepEqual((await listPollCandidates(pool, { scopeId: otherScope, accountId: real, now, maxPostAgeMs: 90 * 86_400_000 })).map((item) => item.externalPostId).sort(), [xId(ONE), xId(TWO)]);
  // The first scope's own posts did not change.
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM posts WHERE account_id = $1 AND external_post_id IS NULL", [accountId])).rows[0].n, 2);

  // The database itself refuses a post with two different numbers.
  await assert.rejects(() => pool.query("UPDATE posts SET external_post_id = 'other' WHERE account_id = $1 AND reported_post_id = $2", [accountId, xId(ONE)]), /posts_reported_id_agrees/);
  await pool.end();
});

test("a year of heavy posting is previewed and stored whole, with a bounded answer", async () => {
  const { pool, preview, commit, totals } = await world("irl_export_volume");
  const start = Date.parse(CUTOFF);
  const count = 9_000;
  const bytes = file(...Array.from({ length: count }, (_, index) => row(new Date(start + index * 120_000).toISOString(), String(index), `${index} ${"文".repeat(80)}`)));
  // The longest time in which this process could do nothing else.
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  const started = Date.now();
  const shown = await preview(bytes);
  assert.equal(shown.summary.readings, count);
  assert.ok(JSON.stringify(shown).length < 100_000);
  const previewed = Date.now();
  await commit(shown);
  assert.deepEqual(await totals(), { posts: count, readings: count });
  const seconds = (Date.now() - started) / 1000;
  delay.disable();
  // Reported, not asserted: a time limit would only test how busy the machine is.
  const size = (await pool.query("SELECT pg_total_relation_size('import_batches')::int AS bytes")).rows[0].bytes;
  console.log(`# ${bytes.length} bytes, ${count} rows: preview ${((previewed - started) / 1000).toFixed(1)} s, commit ${(seconds - (previewed - started) / 1000).toFixed(1)} s, busy at most ${(delay.max / 1e6).toFixed(0)} ms, batches ${size} bytes`);
  await pool.end();
});

const encryptionKey = Buffer.alloc(32, 7).toString("base64");
const keyring = credentialKeyring({ activeKeyId: "local-1", activeKey: encryptionKey });
/** Saves an invented login and asks an invented X, which answers with this profile and these own posts. */
async function connect(pool: pg.Pool, actorUserId: string, scopeId: string, accountId: string, profile: string, own: string[], posts: Array<{ postId: string; externalPostId: string }>) {
  const sessionId = randomUUID();
  const start = await beginOAuthAttempt(pool, { actorUserId, sessionId, scopeId, provider: "x", intendedAccountId: accountId, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey });
  await saveXLogin(pool, { state: start.state, code: "code", actorUserId, sessionId, clientId: "client", clientSecret: "secret", redirectUri: "http://localhost:3000/api/v1/oauth/callback", keyring,
    fetchImpl: async () => new Response(JSON.stringify({ access_token: "access", refresh_token: "refresh" }), { status: 200 }) });
  const collector = fixtureIdentityEvidence({ profile: { platform: "x", identityNamespace: "global", externalAccountId: profile, entityType: "profile", displayHandle: "@Demo_Writer" }, posts: own.map((externalPostId) => ({ externalPostId, authorExternalAccountId: profile })) });
  return upgradeManualAccount(pool, { actorUserId, scopeId, accountId, keyring, adapter: () => collector, posts });
}
const reason = (expected: string) => (error: unknown) => error instanceof ContractError && error.details?.reason === expected;

test("a stated number binds a post: a login check cannot give it another one, nor a second post the same one", async () => {
  const { pool, owner, scopeId, accountId, preview, commit } = await world("irl_export_upgrade");
  await commit(await preview(file(row(ONE), row(TWO))));
  const imported = (await pool.query("SELECT id FROM posts WHERE reported_post_id = $1", [xId(ONE)])).rows[0].id as string;
  const typed = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "typed", publishedAt: THREE })).postId;
  const linked = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, post: `https://x.com/demo_writer/status/${xId(THREE)}?s=20`, publishedAt: THREE })).postId;
  const own = [xId(ONE), xId(TWO), xId(THREE)];
  await assert.rejects(() => connect(pool, owner, scopeId, accountId, "p1", own, [{ postId: imported, externalPostId: xId(THREE) }]), reason("OTHER_NUMBER_STATED"));
  await assert.rejects(() => connect(pool, owner, scopeId, accountId, "p1", own, [{ postId: linked, externalPostId: xId(TWO) }]), reason("OTHER_NUMBER_STATED"));
  await assert.rejects(() => connect(pool, owner, scopeId, accountId, "p1", own, [{ postId: typed, externalPostId: xId(TWO) }]), reason("NUMBER_ON_OTHER_POST"));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM posts WHERE external_post_id IS NOT NULL")).rows[0].n, 0);
  assert.equal((await connect(pool, owner, scopeId, accountId, "p1", own, [{ postId: imported, externalPostId: xId(ONE) }, { postId: linked, externalPostId: xId(THREE) }])).outcome, "upgraded");
  // Preview and commit still agree on every post.
  const later = new Date("2026-10-22T12:00:00.000Z"), soon = new Date("2026-10-22T12:05:00.000Z");
  const next = await preview(file(row(ONE, "20"), row(TWO, "21"), row(THREE, "22")), { readAt: later, now: soon });
  assert.deepEqual([next.summary.newPosts, next.summary.readings], [0, 3]);
  assert.equal((await commit(next, { now: soon })).readings, 3);
  await pool.end();
});

test("approving a duplicate account joins posts by their stated number or link and stores no second reading for a moment", async () => {
  const { pool, owner, scopeId, accountId: stub, preview, commit } = await world("irl_export_review");
  const target = await account(pool, scopeId);
  await connect(pool, owner, scopeId, target, "p2", [], []);
  const bytes = file(row(ONE, "10"), row(TWO, "20"));
  await commit(await preview(bytes, { accountId: target }));
  await commit(await preview(bytes));
  // Other names on both sides, so only the numbers can join them.
  await pool.query("UPDATE posts SET manual_dedup_key = 'renamed ' || manual_dedup_key WHERE account_id = $1", [target]);
  await createManualPost(pool, { actorUserId: owner, scopeId, accountId: target, dedupKey: "linked here", post: `https://twitter.com/demo_writer/status/${xId(THREE)}`, publishedAt: THREE });
  const third = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId: stub, dedupKey: "third", publishedAt: THREE })).postId;
  const ids = (await pool.query("SELECT id, reported_post_id AS n FROM posts WHERE account_id = $1 AND reported_post_id IS NOT NULL", [stub])).rows.map((item) => ({ postId: item.id as string, externalPostId: item.n as string }));
  const review = await connect(pool, owner, scopeId, stub, "p2", [xId(ONE), xId(TWO), xId(THREE)], [...ids, { postId: third, externalPostId: xId(THREE) }]);
  assert.equal(review.outcome, "review_required");
  await decideAccountReview(pool, { actorUserId: owner, scopeId, reviewId: (review as { reviewId: string }).reviewId, decision: "approve" });
  const active = await pool.query("SELECT external_post_id AS n, (SELECT count(*)::int FROM post_snapshots WHERE post_id = posts.id) AS readings FROM posts WHERE account_id = $1 AND deletion_state = 'ACTIVE' ORDER BY published_at", [target]);
  assert.deepEqual(active.rows, [{ n: xId(ONE), readings: 1 }, { n: xId(TWO), readings: 1 }, { n: xId(THREE), readings: 0 }]);
  await pool.end();
});

test("hand-typed posts are recognised by link, and the list for matching is not crowded out by imports", async () => {
  const { pool, owner, scopeId, accountId, preview, commit } = await world("irl_export_links");
  const make = (post: string, publishedAt: string | null, dedupKey: string) => createManualPost(pool, { actorUserId: owner, scopeId, accountId, post, dedupKey, publishedAt });
  const dated = (await make(`https://mobile.twitter.com/Demo_Writer/status/${xId(ONE)}/photo/1`, "2026-10-10T08:00:00.000Z", "dated")).postId;
  const undated = (await make(`x.com/demo_writer/status/${xId(TWO)}`, null, "undated")).postId;
  const early = (await make(`x.com/demo_writer/status/${xId(THREE)}`, null, "early")).postId;
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: early, observedAt: ONE, collectedAt: NOW.toISOString(), observationKey: "k", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "1" }] });
  await make("no link at all", "2026-10-09T08:00:00.000Z", "wordless");
  const shown = await preview(file(row(ONE), row(TWO), row(THREE), ...Array.from({ length: 60 }, (_, index) => row(new Date(Date.parse(THREE) + (index + 1) * 60_000).toISOString()))));
  assert.deepEqual([shown.summary.matchedByLink, shown.summary.newPosts, shown.summary.readings], [2, 60, 62]);
  assert.deepEqual(shown.summary.skipped.map((group) => group.reason), ["OWN_READING_TOO_EARLY"]);
  await commit(shown);
  const known = await pool.query("SELECT id, reported_post_id AS n, published_at, manual_dedup_key AS name FROM posts WHERE id = ANY($1) ORDER BY published_at", [[dated, undated]]);
  // A typed time and name stay; a missing time is taken from the file.
  assert.deepEqual(known.rows.map((item) => [item.id, item.n, item.published_at.toISOString(), item.name]), [[dated, xId(ONE), "2026-10-10T08:00:00.000Z", "dated"], [undated, xId(TWO), TWO, "undated"]]);
  assert.deepEqual((await listScopePosts(pool, { actorUserId: owner, scopeId, unmatched: true })).map((post) => post.title), ["wordless", "early"]);
  assert.equal((await listScopePosts(pool, { actorUserId: owner, scopeId })).length, 50);
  await pool.end();
});

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function igCode(at: string): string {
  let id = (BigInt(Date.parse(at)) - 1314220021721n) << 23n, text = "";
  for (let index = 0; index < 11; index += 1) { text = ALPHABET[Number(id % 64n)] + text; id /= 64n; }
  return text;
}
// 09:30 Pacific in October is 16:30 UTC.
const igRow = (id: number, date: number, user: string, counts = "500,400,30,2,1,5,6") => `1790000000000000${id},1,${user},Demo,Caption ${id},0,10/${date}/2026 09:30,https://www.instagram.com/p/${igCode(`2026-10-${date}T16:29:50.000Z`)}/,IG image,,Lifetime,${counts}`;
const IG_HEADER = "Post ID,Account ID,Account username,Account name,Description,Duration (sec),Publish time,Permalink,Post type,Data comment,Date,Views,Reach,Likes,Shares,Follows,Comments,Saves";

test("an Instagram file fills only the chosen account, with its own counts and never impressions", async () => {
  const { pool, owner, scopeId, preview, commit } = await world("irl_export_instagram");
  const accountId = await account(pool, scopeId, { platform: "instagram", handle: "demo.studio" });
  const typed = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "by link", post: `https://www.instagram.com/demo.studio/reel/${igCode("2026-10-11T16:29:50.000Z")}/?igsh=x`, publishedAt: null })).postId;
  const bytes = Buffer.from(`\uFEFF${[IG_HEADER, igRow(1, 10, "demo.studio"), igRow(2, 11, "Demo.Studio", "0,,7,,,,"), igRow(3, 12, "second.account"), igRow(4, 13, "demo.studio", ",,,,,,")].join("\n")}`);
  assert.deepEqual((await inspectExportFile(pool, { actorUserId: owner, scopeId, accountId, bytes })).handles, ["demo.studio", "second.account"]);
  const shown = await preview(bytes, { accountId });
  assert.deepEqual(shown.counters, ["likes", "replies", "views", "reach", "shares", "saves"]);
  assert.deepEqual([shown.summary.newPosts, shown.summary.readings, shown.summary.matchedByLink], [1, 2, 1]);
  assert.deepEqual(shown.summary.skipped.map((group) => [group.reason, group.rows.map((item) => item.row)]).sort(), [["NO_COUNTS", [5]], ["OTHER_ACCOUNT", [4]]]);
  assert.doesNotMatch(JSON.stringify(shown), /second\.account|Caption 3/);
  await commit(shown);
  const stored = await pool.query("SELECT views::text, reach::text, likes::text, replies::text, shares::text, saves::text, impressions, post_id = $1 AS typed FROM post_snapshots ORDER BY typed", [typed]);
  assert.deepEqual(stored.rows, [{ views: "500", reach: "400", likes: "30", replies: "5", shares: "2", saves: "6", impressions: null, typed: false }, { views: "0", reach: null, likes: "7", replies: null, shares: null, saves: null, impressions: null, typed: true }]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM posts WHERE account_id = $1", [accountId])).rows[0].n, 2);
  await pool.end();
});

const crcless = (name: string, data: string, offset: number) => {
  const bytes = Buffer.from(data), title = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(title.length, 26);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(title.length, 28); central.writeUInt32LE(offset, 42);
  return { file: Buffer.concat([local, title, bytes]), entry: Buffer.concat([central, title]) };
};
/** An invented workbook of inline strings, stored without compression. */
function xlsx(sheets: Record<string, string[][]>): Buffer {
  const names = Object.keys(sheets), parts: Array<[string, string]> = [
    ["xl/workbook.xml", `<workbook><sheets>${names.map((name, index) => `<sheet name="${name}" r:id="r${index}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships>${names.map((_, index) => `<Relationship Id="r${index}" Target="worksheets/s${index}.xml"/>`).join("")}</Relationships>`],
    ...names.map((name, index): [string, string] => [`xl/worksheets/s${index}.xml`, `<worksheet><sheetData>${sheets[name]!.map((cells) => `<row>${cells.map((cell) => `<c t="inlineStr"><is><t>${cell}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`]),
  ];
  let offset = 0;
  const made = parts.map(([name, data]) => { const part = crcless(name, data, offset); offset += part.file.length; return part; });
  const directory = Buffer.concat(made.map((part) => part.entry)), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(made.length, 8); end.writeUInt16LE(made.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...made.map((part) => part.file), directory, end]);
}

test("LinkedIn files store one post's counts, or the follower total at an honest time", async () => {
  const { pool, owner, scopeId, preview, commit } = await world("irl_export_linkedin");
  const accountId = await account(pool, scopeId, { platform: "linkedin", handle: "linkedin.com/in/Demo-Writer" });
  const created = "2026-10-12T05:31:22.000Z", id = String(BigInt(Date.parse(created)) << 22n);
  const single = (url: string) => xlsx({ "Post analytics": [["Post URL", url], ["Post Date", "10/12/2026"], ["Post Publish Time", "11:01 AM"], ["Impressions", "1200"], ["Members reached", "900"], ["Reactions", "40"], ["Comments", "0"], ["Reposts", "2"], ["Saves", "7"]] });
  const named = await preview(single(`https://www.linkedin.com/posts/demo-writer_words-share-${id}-AbCd`), { accountId });
  assert.deepEqual([named.counters, named.summary.accountUnnamed], [["impressions", "likes", "replies", "reposts"], false]);
  await commit(named);
  assert.deepEqual((await pool.query("SELECT impressions::text, likes::text, replies::text, reposts::text, saves, reported_post_id AS n, posts.published_at FROM post_snapshots JOIN posts ON posts.id = post_id")).rows,
    [{ impressions: "1200", likes: "40", replies: "0", reposts: "2", saves: null, n: `urn:li:share:${id}`, published_at: new Date(created) }]);
  await assert.rejects(() => preview(single(`https://www.linkedin.com/posts/someone-else_words-share-${id}-AbCd`), { accountId }), refused("WRONG_ACCOUNT"));

  // The aggregate file names nobody: the person must say it is this account.
  const total = (value: string) => xlsx({ ENGAGEMENT: [["Date"]], "TOP POSTS": [["x", "777"]], FOLLOWERS: [["Total followers on 10/18/2026", value], ["10/17/2026", "1"], ["10/18/2026", "1"]] });
  const shown = await preview(total("4321"), { accountId });
  assert.deepEqual([shown.summary.accountUnnamed, shown.summary.readings, shown.summary.recordedAt, shown.summary.followers], [true, 1, "2026-10-18T23:59:59.000Z", { date: "2026-10-18", value: "4321" }]);
  await assert.rejects(() => commit(shown), code("IMPORT_INVALID"));
  await commit(shown, { confirmAccount: true });
  const stored = await pool.query("SELECT followers::text, observed_at, source_kind, trust FROM account_snapshots");
  assert.deepEqual(stored.rows, [{ followers: "4321", observed_at: new Date("2026-10-18T23:59:59.000Z"), source_kind: "IMPORT", trust: "SELF_REPORTED" }]);
  assert.equal((await preview(total("4321"), { accountId })).summary.alreadyStored, 1);
  assert.deepEqual((await preview(total("4322"), { accountId })).summary.skipped, [{ reason: "DIFFERENT_VALUE", count: 1, rows: [{ row: 1, column: "followers", stored: "4321", file: "4322" }] }]);
  // Downloaded during that day: never recorded later than the download. Before the day began anywhere: impossible.
  const during = new Date("2026-10-18T09:00:00.000Z");
  assert.equal((await preview(total("4320"), { accountId, readAt: during })).summary.recordedAt, during.toISOString());
  await assert.rejects(() => preview(total("4320"), { accountId, readAt: new Date("2026-10-17T09:00:00.000Z") }), refused("READING_BEFORE_TOTAL"));
  await assert.rejects(async () => preview(total("1"), { accountId: await account(pool, scopeId, { platform: "linkedin", handle: "linkedin.com/company/demo" }) }), refused("COMPANY_ACCOUNT"));
  // Undo works for followers too.
  await undoImport(pool, { actorUserId: owner, scopeId, importId: shown.importId, now: NOW });
  assert.equal((await preview(total("4322"), { accountId })).summary.readings, 1);
  await pool.end();
});

test("an import with a wrong download time is undone whole, and the same file can be imported again", async () => {
  const { pool, owner, member, scopeId, accountId, preview, commit } = await world("irl_export_undo");
  const kept = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: "typed", post: `https://x.com/demo_writer/status/${xId(THREE)}`, publishedAt: THREE })).postId;
  const bytes = file(row(ONE, "10"), row(TWO, "20"), row(THREE, "30"));
  const wrong = new Date(READ.getTime() - 3_600_000);
  const shown = await preview(bytes, { readAt: wrong });
  await commit(shown);
  const undo = (extra: Partial<Parameters<typeof undoImport>[1]> = {}) => undoImport(pool, { actorUserId: owner, scopeId, importId: shown.importId, now: NOW, ...extra });
  const post = (at: string) => pool.query("SELECT id FROM posts WHERE reported_post_id = $1 AND deletion_state = 'ACTIVE'", [xId(at)]).then((found) => found.rows[0]?.id as string);
  const reading = (id: string) => pool.query("SELECT id FROM post_snapshots WHERE post_id = $1 ORDER BY collected_at LIMIT 1", [id]).then((found) => found.rows[0].id as string);
  const [first, second] = [await post(ONE), await post(TWO)];
  // One reading corrected since, one withdrawn already, and one post with a reading of its own.
  await correctPostReading(pool, { actorUserId: owner, scopeId, postId: first, snapshotId: await reading(first), observationKey: "fix", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "11" }], now: NOW });
  assert.equal((await preview(bytes, { readAt: wrong })).summary.alreadyStored, 3, "a corrected reading still answers to its file");
  await withdrawPostReading(pool, { actorUserId: owner, scopeId, postId: second, snapshotId: await reading(second), now: NOW });
  await addManualObservation(pool, { actorUserId: owner, scopeId, accountId, postId: second, observedAt: "2026-10-13T00:00:00.000Z", collectedAt: NOW.toISOString(), observationKey: "own", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "5" }] });

  await assert.rejects(() => undo({ actorUserId: member }), code("INSUFFICIENT_ROLE"));
  const elsewhere = (await createWorkspace(pool, { ownerUserId: owner, name: "Elsewhere" })).scopeId;
  await assert.rejects(() => undo({ scopeId: elsewhere }), code("NOT_FOUND"));
  const [done, again] = await Promise.all([undo(), undo()]);
  assert.deepEqual(done, { importId: shown.importId, withdrawn: 2, removedPosts: 1 });
  assert.deepEqual(again, done);
  const counting = async () => (await pool.query("SELECT post_id, likes::text FROM post_snapshots s WHERE NOT withdrawn AND NOT EXISTS (SELECT 1 FROM post_snapshots later WHERE later.supersedes_snapshot_id = s.id)")).rows;
  assert.deepEqual(await counting(), [{ post_id: second, likes: "5" }]);
  assert.deepEqual((await pool.query("SELECT id FROM posts WHERE deletion_state = 'ACTIVE' ORDER BY published_at")).rows.map((item) => item.id), [second, kept]);
  assert.ok((await listImports(pool, { actorUserId: owner, scopeId }))[0]!.undoneAt);
  await assert.rejects(() => listImports(pool, { actorUserId: member, scopeId }), code("INSUFFICIENT_ROLE"));
  // A late second commit of the same preview does not bring it back.
  assert.equal((await commit(shown)).readings, 3);
  assert.equal((await counting()).length, 1);

  // At the first time again: what the undo took back returns, what a person took back by hand needs their word.
  const same = await preview(bytes, { readAt: wrong });
  assert.deepEqual([same.summary.readings, same.summary.skipped.map((group) => [group.reason, group.count])], [2, [["WITHDRAWN", 1]]]);
  const restored = await preview(bytes, { readAt: wrong, restoreWithdrawn: true });
  assert.deepEqual([restored.summary.readings, restored.summary.skippedRows], [3, 0]);
  await commit(restored);
  await undo({ importId: restored.importId });

  const right = await preview(bytes);
  assert.deepEqual([right.summary.newPosts, right.summary.readings, right.summary.skippedRows], [1, 3, 0]);
  await commit(right);
  assert.deepEqual((await counting()).map((item) => item.likes).sort(), ["10", "20", "30", "5"]);
  // Undone and imported once more at the very same time.
  await undoImport(pool, { actorUserId: owner, scopeId, importId: right.importId, now: NOW });
  const third = await preview(bytes);
  await commit(third);
  assert.equal((await counting()).length, 4);
  // irl's own CSV can be undone the same way, and a post removed by hand is not brought back by a file.
  await removeManualPost(pool, { actorUserId: owner, scopeId, postId: await post(ONE) });
  assert.deepEqual((await preview(file(row(ONE, "12")), { readAt: new Date(READ.getTime() + 1000) })).summary.skipped.map((group) => group.reason), ["POST_REMOVED"]);
  await pool.end();
});

test("the text, link and number of an imported post never enter what a model is sent", async () => {
  const { pool, preview, commit, scopeId, accountId } = await world("irl_export_ai");
  const secret = "Zanzibar launch words";
  await commit(await preview(file(row(ONE, "10", secret), row(TWO, "12", secret))));
  const post = (await pool.query("SELECT id FROM posts WHERE reported_post_id = $1", [xId(ONE)])).rows[0].id as string;
  const client = await pool.connect();
  try {
    for (const subject of [{ type: "post", postId: post } as const, { type: "account_period", accountId, from: "2026-10-08", to: "2026-10-20" } as const]) {
      const { result } = await loadReportEvidence(client, { scopeId, subject, now: NOW });
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual(result.bundle.sources.map((item) => item.sourceKind), ["IMPORT"]);
      assert.doesNotMatch(JSON.stringify(result.bundle), new RegExp(`Zanzibar|x\\.com|${xId(ONE)}|${xId(TWO)}|demo_writer`, "i"));
    }
  } finally { client.release(); }
  await pool.end();
});
