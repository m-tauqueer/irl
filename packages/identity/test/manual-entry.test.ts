import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { ContractError, countersFor } from "@ca/contracts";
import { withTransaction } from "@ca/database";
import { EVIDENCE_LIMITS, modelInput, readCounts, type MetricDraft } from "@ca/domain";
import {
  IMPORT_FORMAT, IMPORT_FORMAT_V2, addFollowerReading, addPostReading, audienceChange, commitImportBatch, correctFollowerReading, correctPostReading, createManualPost, createManualStub, createWorkspace, editManualPost,
  exportScope, listAccountHealth, listPostFacts, listPostObservations, listQuickUpdate, loadPostAnalytics, previewImportBatch, removeManualPost, renameAccountDisplay, saveQuickUpdate, scopeOverview, withdrawFollowerReading, withdrawPostReading,
} from "../src/index.js";
import { loadReportEvidence } from "../src/report-evidence.js";

// Decision 0025: everything a person can put in by hand, against a real PostgreSQL.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const urlOf = (name: string) => { const url = new URL(adminUrl); url.pathname = `/${name}`; return url.toString(); };
const TRACKING = "2026-10-07T00:00:00.000Z";
const H = 3_600_000;

async function fresh(name: string): Promise<pg.Pool> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  return new pg.Pool({ connectionString: urlOf(name), max: 12 });
}

let pool: pg.Pool;
let owner: string, member: string, stranger: string, scopeId: string, otherScope: string, x: string, instagram: string, linkedin: string;

async function user(on: pg.Pool, subject: string): Promise<string> {
  const id = randomUUID();
  await on.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $3, 'example.com')", [id, subject, `${subject}@example.com`]);
  return id;
}

test.before(async () => {
  pool = await fresh("irl_manual_entry");
  execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: urlOf("irl_manual_entry") }, stdio: "pipe" });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', $1)", [TRACKING]);
  [owner, member, stranger] = [await user(pool, "owner"), await user(pool, "member"), await user(pool, "stranger")];
  scopeId = (await createWorkspace(pool, { ownerUserId: owner, name: "Entry" })).scopeId;
  otherScope = (await createWorkspace(pool, { ownerUserId: stranger, name: "Elsewhere" })).scopeId;
  await pool.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, member]);
  const account = async (platform: string) => (await createManualStub(pool, { actorUserId: owner, scopeId, platform, displayHandle: `${platform}_desk` })).accountId;
  [x, instagram, linkedin] = [await account("x"), await account("instagram"), await account("linkedin")];
});
test.after(() => pool?.end());

function refused(code: string, reason?: string, more: Record<string, unknown> = {}) {
  return (error: unknown) => {
    assert.ok(error instanceof ContractError, String(error));
    assert.deepEqual([error.code, error.details?.reason], [code, reason]);
    for (const [name, value] of Object.entries(more)) assert.deepEqual(error.details?.[name], value, name);
    return true;
  };
}
const counts = (values: Record<string, string>): MetricDraft[] => readCounts(values);
let names = 0;
const newPost = async (accountId = x, publishedAt: string | null = "2026-10-10T09:00:00.000Z") => (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: `post ${names += 1}`, publishedAt })).postId;
const add = (postId: string, observedAt: string, values: Record<string, string>, extra: Record<string, unknown> = {}) => addPostReading(pool, { actorUserId: owner, scopeId, postId, observedAt, observationKey: `key-${names += 1}`, metrics: counts(values), ...extra });
const stored = async (postId: string) => (await pool.query("SELECT id, likes::text, replies::text, withdrawn, supersedes_snapshot_id FROM post_snapshots WHERE post_id = $1 ORDER BY collected_at, id", [postId])).rows;
const facts = (postId: string, knowledgeCutoffAt = new Date()) => loadPostAnalytics(pool, { actorUserId: owner, scopeId, postId, asOf: new Date(), knowledgeCutoffAt });

test("counts, handles and posts are read as typed or refused; nothing ambiguous is guessed", async () => {
  for (const [raw, value] of [["1,204", "1204"], ["12,345,678", "12345678"], [" 0 ", "0"], ["999", "999"], ["9223372036854775807", "9223372036854775807"]]) assert.equal(counts({ likes: raw! })[0]!.value, value, raw);
  for (const raw of ["1,2", "1.204", "1,2045", "01,204", "0,123", "1,204,5", "1 204", "1,204.5", "1,204K", "-3", "1e3", "9223372036854775808", "9,223,372,036,854,775,808"]) assert.throws(() => counts({ likes: raw }), refused("VALIDATION_ERROR", "INVALID_COUNT", { metric: "likes" }), raw);
  const handle = async (platform: string, displayHandle: string) => {
    const { accountId } = await createManualStub(pool, { actorUserId: stranger, scopeId: otherScope, platform, displayHandle });
    return (await pool.query("SELECT display_handle FROM scope_accounts WHERE id = $1", [accountId])).rows[0].display_handle;
  };
  for (const [platform, raw, clean] of [
    ["x", "https://x.com/bo_makes?s=20", "bo_makes"], ["x", "twitter.com/bo_makes/status/123", "bo_makes"], ["x", "@@bo_makes", "bo_makes"], ["instagram", "https://www.instagram.com/bo.makes/", "bo.makes"],
    ["linkedin", "https://www.linkedin.com/in/bo-makes/?trk=x", "linkedin.com/in/bo-makes"], ["linkedin", "linkedin.com/company/acme", "linkedin.com/company/acme"], ["x", "A plain label", "A plain label"],
  ] as const) assert.equal(await handle(platform, raw), clean, raw);
  await assert.rejects(handle("x", "https://instagram.com/bo"), refused("VALIDATION_ERROR", "WRONG_PLATFORM"));
  await assert.rejects(handle("x", "https://example.com/bo"), refused("VALIDATION_ERROR", "WRONG_PLATFORM"));
  for (const [platform, raw] of [["x", "https://x.com/home"], ["instagram", "https://instagram.com/p/abc"], ["linkedin", "https://linkedin.com/feed"], ["x", "@"]] as const) await assert.rejects(handle(platform, raw), refused("VALIDATION_ERROR", "NOT_A_PROFILE"), raw);
  await assert.rejects(handle("reddit", "bo"), refused("VALIDATION_ERROR", "PLATFORM_NOT_OFFERED"));
});

test("a likely duplicate account is named once and then allowed; an account can be renamed", async () => {
  const again = (extra: object) => createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "https://x.com/X_Desk", ...extra });
  await assert.rejects(again({ allowDuplicate: false }), refused("CONFLICT", "LIKELY_DUPLICATE", { accountId: x, handle: "X_Desk" }));
  const { accountId } = await again({ allowDuplicate: true });
  // Another scope's account with that handle is neither found nor mentioned.
  await createManualStub(pool, { actorUserId: stranger, scopeId: otherScope, platform: "x", displayHandle: "x_desk", allowDuplicate: false });
  const rename = (actorUserId: string, scope = scopeId) => renameAccountDisplay(pool, { actorUserId, scopeId: scope, accountId, displayHandle: "@second_desk" });
  await assert.rejects(rename(member), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(rename(stranger), refused("FORBIDDEN_SCOPE"));
  await assert.rejects(rename(stranger, otherScope), refused("NOT_FOUND"));
  await rename(owner);
  assert.equal((await listAccountHealth(pool, { actorUserId: owner, scopeId })).find((account) => account.accountId === accountId)?.displayHandle, "second_desk");
});

test("a post and its first counts are stored together or not at all", async () => {
  const now = new Date("2026-10-20T12:00:00.000Z");
  const create = (extra: object) => createManualPost(pool, { actorUserId: owner, scopeId, accountId: x, now, ...extra });
  const linked = await create({ post: "https://x.com/bo_makes/status/42?s=20#top", publishedAt: "2026-10-20T10:00:00Z", reading: { observedAt: now.toISOString(), observationKey: "first", metrics: counts({ likes: "1,204", quotes: "3", bookmarks: "9" }) } });
  const row = (await pool.query("SELECT manual_dedup_key, canonical_url FROM posts WHERE id = $1", [linked.postId])).rows[0];
  assert.deepEqual(row, { manual_dedup_key: "x.com/bo_makes/status/42", canonical_url: "https://x.com/bo_makes/status/42" });
  const reading = (await pool.query("SELECT likes::text, quotes::text, bookmarks::text, impressions, trust, source_kind FROM post_snapshots WHERE id = $1", [linked.snapshotId])).rows[0];
  assert.deepEqual(reading, { likes: "1204", quotes: "3", bookmarks: "9", impressions: null, trust: "SELF_REPORTED", source_kind: "MANUAL" });
  const text = `A thought about ${"typing ".repeat(30)}numbers`;
  const { postId } = await create({ post: text });
  const written = (await pool.query("SELECT manual_dedup_key, content_metadata FROM posts WHERE id = $1", [postId])).rows[0];
  assert.equal(written.content_metadata.text, text);
  assert.ok(written.manual_dedup_key.length <= 81 && written.manual_dedup_key.endsWith("…"));

  await assert.rejects(create({ post: "https://x.com/bo_makes/status/42" }), refused("CONFLICT", "NAME_TAKEN"));
  await assert.rejects(create({}), refused("VALIDATION_ERROR", "POST_MISSING"));
  await assert.rejects(create({ post: "https://user:pass@x.com/a" }), refused("VALIDATION_ERROR", "INVALID_LINK"));
  await assert.rejects(create({ dedupKey: "early", publishedAt: "2026-10-06T23:59:59Z" }), refused("VALIDATION_ERROR", "BEFORE_TRACKING", { trackingSince: TRACKING }));
  // One minute of clock difference is allowed, as elsewhere.
  await assert.rejects(create({ dedupKey: "future", publishedAt: "2026-10-20T12:01:01Z" }), refused("VALIDATION_ERROR", "FUTURE_PUBLICATION"));
  await create({ dedupKey: "fast clock", publishedAt: "2026-10-20T12:00:59Z" });
  // The first reading fails, so there is no post either.
  await assert.rejects(create({ dedupKey: "half", publishedAt: "2026-10-20T10:00:00Z", reading: { observedAt: "2026-10-20T09:00:00Z", observationKey: "f", metrics: counts({ likes: "1" }) } }), refused("VALIDATION_ERROR", "BEFORE_PUBLICATION"));
  assert.equal((await pool.query("SELECT 1 FROM posts WHERE manual_dedup_key = 'half'")).rowCount, 0);
});

test("a second reading at the same time is refused with the one that is there; a retry stores once", async () => {
  const postId = await newPost();
  const at = "2026-10-10T12:00:00.000Z";
  const first = await add(postId, at, { likes: "18900" }, { observationKey: "same" });
  assert.deepEqual(await add(postId, at, { likes: "18,900" }, { observationKey: "same" }), { snapshotId: first.snapshotId, created: false });
  await assert.rejects(add(postId, at, { likes: "1" }, { observationKey: "same" }), refused("CONFLICT"));
  await assert.rejects(add(postId, "2026-10-10T14:00:00+02:00", { likes: "1890" }), refused("CONFLICT", "READING_EXISTS", { reading: { snapshotId: first.snapshotId, observedAt: at, sourceKind: "MANUAL", counts: { likes: "18900" } } }));
  await assert.rejects(add(postId, new Date(Date.now() + 2 * 60_000).toISOString(), { likes: "1" }), refused("VALIDATION_ERROR", "FUTURE_READING"));
  await assert.rejects(add(postId, "2026-10-10T12:00:00", { likes: "1" }), refused("VALIDATION_ERROR", "INVALID_TIME"));
  await assert.rejects(add(postId, "2026-10-10T13:00:00Z", {}), refused("VALIDATION_ERROR", "NO_COUNTS"));
  await assert.rejects(add(postId, "2026-10-10T13:00:00Z", { views: "4" }), refused("VALIDATION_ERROR", "UNSUPPORTED_COUNT", { metric: "views" }));
  // Twenty at once at one time: one reading.
  const raced = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => add(postId, "2026-10-10T15:00:00Z", { likes: String(index) })));
  assert.equal(raced.filter((item) => item.status === "fulfilled").length, 1);
  for (const item of raced) if (item.status === "rejected") refused("CONFLICT", "READING_EXISTS")(item.reason);
  // A clock a few seconds fast stores the moment of arrival, and the retry still finds it.
  const now = new Date("2026-10-11T00:00:00Z"), ahead = "2026-10-11T00:00:30Z";
  const fast = await add(postId, ahead, { likes: "30000" }, { observationKey: "fast", now });
  assert.deepEqual(await add(postId, ahead, { likes: "30000" }, { observationKey: "fast", now: new Date(now.getTime() + 10_000) }), { snapshotId: fast.snapshotId, created: false });
  assert.equal((await pool.query("SELECT observed_at FROM post_snapshots WHERE id = $1", [fast.snapshotId])).rows[0].observed_at.getTime(), now.getTime());
});

test("a correction keeps the original, replaces it everywhere, and survives a double submit and a race", async () => {
  const postId = await newPost();
  await add(postId, "2026-10-10T10:00:00Z", { likes: "100" });
  const wrong = (await add(postId, "2026-10-10T12:00:00Z", { likes: "18900", replies: "4", impressions: "1.2K" })).snapshotId;
  const before = new Date();
  assert.equal((await facts(postId, before)).value, "18900");
  const correct = (likes: string, observationKey: string, extra: object = {}) => correctPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: wrong, observationKey, metrics: counts({ likes }), ...extra });
  await assert.rejects(correct("1890", "k", { actorUserId: member }), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(correct("1890", "k", { actorUserId: stranger }), refused("FORBIDDEN_SCOPE"));
  await assert.rejects(correct("1890", "k", { actorUserId: stranger, scopeId: otherScope }), refused("NOT_FOUND"));
  await assert.rejects(correct("1890", "k", { postId: await newPost() }), refused("NOT_FOUND"));
  await assert.rejects(correct("1890", "k", { metrics: counts({ reach: "5" }) }), refused("VALIDATION_ERROR", "UNSUPPORTED_COUNT"));
  await assert.rejects(correct("1890", "k", { metrics: counts({ likes: "", replies: "", impressions: "" }) }), refused("VALIDATION_ERROR", "NO_COUNTS"));
  assert.deepEqual(await correct("18900", "k"), { snapshotId: wrong, replacedSnapshotId: null, status: "UNCHANGED", created: false });
  assert.equal((await stored(postId)).length, 2);

  // A double press sends one key twice; two people send two different keys.
  const raced = await Promise.allSettled([correct("1890", "press"), correct("1890", "press"), correct("1891", "other")]);
  const done = raced.flatMap((item) => item.status === "fulfilled" ? [item.value] : []);
  const winner = done.find((item) => item.created)!;
  assert.equal(done.filter((item) => item.created).length, 1);
  assert.ok(done.every((item) => item.snapshotId === winner.snapshotId));
  for (const item of raced) if (item.status === "rejected") refused("CONFLICT", "ALREADY_REVISED")(item.reason);
  const rows = await stored(postId);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find((row) => row.id === wrong)?.likes, "18900");
  // What the correction did not mention is kept.
  assert.equal(rows.find((row) => row.supersedes_snapshot_id === wrong)?.replies, "4");
  assert.match((await facts(postId)).value!, /^189[01]$/);
  assert.equal((await facts(postId, before)).value, "18900");
  // The original can be revised once; the correction itself can be corrected in turn.
  await assert.rejects(correct("7", "late"), refused("CONFLICT", "ALREADY_REVISED"));
  const second = await correctPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: winner.snapshotId, observationKey: "again", metrics: counts({ likes: "1,900", replies: "" }) });
  assert.equal(second.status, "CORRECTED");
  const listed = await listPostObservations(pool, { actorUserId: member, scopeId, postId, asOf: new Date(), knowledgeCutoffAt: new Date() });
  assert.deepEqual(listed.items.map((item) => [item.metrics.likes.value, item.metrics.replies.value]), [["100", null], ["1900", null]]);
  const audit = await pool.query("SELECT actor_user_id, target_ids FROM audit_events WHERE scope_id = $1 AND action = 'reading.correct' AND target_ids ? $2 ORDER BY created_at", [scopeId, postId]);
  assert.deepEqual(audit.rows.map((row) => row.actor_user_id), [owner, owner]);
  // A reading the platform reported is not a person's to correct.
  const official = randomUUID(), binding = randomUUID();
  await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'OFFICIAL_API', 't', 't', 'ACTIVE')", [binding, scopeId, x]);
  await pool.query(`INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes)
    SELECT $1, scope_id, account_id, post_id, $2, collection_run_id, 'official', observed_at + interval '1 hour', collected_at, 'LIFETIME', 'OFFICIAL_API', 'API_VERIFIED', 't', metric_schema_version, 'EXACT', '{"likes":{"availability":"PRESENT","quality":"EXACT","value":"5"}}', 5 FROM post_snapshots WHERE id = $3`, [official, binding, wrong]);
  await assert.rejects(correctPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: official, observationKey: "no", metrics: counts({ likes: "6" }) }), refused("VALIDATION_ERROR", "NOT_SELF_REPORTED"));
  await assert.rejects(withdrawPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: official }), refused("VALIDATION_ERROR", "NOT_SELF_REPORTED"));
});

test("a withdrawn reading counts nowhere, the earlier one does, and its time can be used again", async () => {
  const postId = await newPost(linkedin, "2026-10-12T09:00:00.000Z");
  await add(postId, "2026-10-12T10:00:00Z", { likes: "10", impressions: "100" });
  const slip = await add(postId, "2026-10-12T11:00:00Z", { likes: "999", impressions: "9999" });
  const { snapshotId } = await correctPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: slip.snapshotId, observationKey: "c", metrics: counts({ likes: "998" }) });
  const before = new Date();
  const take = (id: string, extra: object = {}) => withdrawPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: id, ...extra });
  await assert.rejects(take(snapshotId, { actorUserId: member }), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(take(snapshotId, { actorUserId: stranger, scopeId: otherScope }), refused("NOT_FOUND"));
  await assert.rejects(take(slip.snapshotId), refused("CONFLICT", "ALREADY_REVISED"));
  const taken = await Promise.all([take(snapshotId), take(snapshotId)]);
  assert.deepEqual(taken.map((item) => [item.status, item.snapshotId === taken[0]!.snapshotId]), [["WITHDRAWN", true], ["WITHDRAWN", true]]);
  assert.equal(taken.filter((item) => item.created).length, 1);
  await assert.rejects(correctPostReading(pool, { actorUserId: owner, scopeId, postId, snapshotId: taken[0]!.snapshotId, observationKey: "x", metrics: counts({ likes: "1" }) }), refused("CONFLICT", "ALREADY_REVISED"));

  const after = await facts(postId);
  assert.deepEqual([after.value, after.metrics.likes.latestObservation?.observedAt, after.metrics.impressions.value], ["10", "2026-10-12T10:00:00.000Z", "100"]);
  assert.equal((await facts(postId, before)).value, "998");
  const range = { actorUserId: owner, scopeId, accountId: linkedin, from: new Date("2026-10-12T00:00:00Z"), to: new Date("2026-10-13T00:00:00Z"), knowledgeCutoffAt: new Date() };
  assert.equal((await scopeOverview(pool, range)).lifetime[0]!.metrics.find((metric) => metric.metric === "likes")?.total, "10");
  assert.equal((await listPostFacts(pool, range)).items[0]!.metrics.likes.value, "10");
  assert.equal((await listPostObservations(pool, { actorUserId: owner, scopeId, postId, asOf: new Date(), knowledgeCutoffAt: new Date() })).total, 1);
  assert.equal((await stored(postId)).length, 4);
  assert.equal((await add(postId, "2026-10-12T11:00:00Z", { likes: "12" })).created, true);
  assert.equal((await facts(postId)).value, "12");
});

test("a post typed in by hand can be edited; its time never passes a reading, by any path", async () => {
  const undated = await newPost(x, null);
  const edit = (postId: string, changes: object, actorUserId = owner, scope = scopeId) => editManualPost(pool, { actorUserId, scopeId: scope, postId, changes });
  const early = await add(undated, "2026-10-14T10:00:00Z", { likes: "5" });
  await add(undated, "2026-10-14T12:00:00Z", { likes: "8" });
  await assert.rejects(edit(undated, { publishedAt: "2026-10-14T10:00:01Z" }), refused("VALIDATION_ERROR", "AFTER_A_READING", { earliestReadingAt: "2026-10-14T10:00:00.000Z" }));
  await edit(undated, { publishedAt: "2026-10-14T10:00:00Z", name: "Named at last", url: "instagram.com/p/xyz?igsh=1", text: "Words" });
  const row = async () => (await pool.query("SELECT manual_dedup_key AS name, canonical_url AS url, content_metadata AS content, published_at FROM posts WHERE id = $1", [undated])).rows[0];
  assert.deepEqual(await row(), { name: "Named at last", url: "https://instagram.com/p/xyz", content: { text: "Words" }, published_at: new Date("2026-10-14T10:00:00Z") });
  await edit(undated, { text: "", url: null });
  assert.deepEqual([(await row()).url, (await row()).content, (await row()).name], [null, {}, "Named at last"]);
  for (const [changes, reason] of [[{ publishedAt: "2026-10-01T00:00:00Z" }, "BEFORE_TRACKING"], [{ publishedAt: "2099-01-01T00:00:00Z" }, "FUTURE_PUBLICATION"], [{ name: " " }, "NAME_MISSING"], [{ name: "n".repeat(121) }, "NAME_TOO_LONG"], [{ url: "javascript:alert(1)" }, "INVALID_LINK"]] as const) await assert.rejects(edit(undated, changes), refused("VALIDATION_ERROR", reason));
  const other = await newPost();
  await assert.rejects(edit(other, { name: "Named at last" }), refused("CONFLICT", "NAME_TAKEN"));
  await assert.rejects(edit(undated, { name: "x" }, member), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(edit(undated, { name: "x" }, stranger, otherScope), refused("NOT_FOUND"));
  // The database refuses it too, for any writer. A withdrawn reading does not hold the time back.
  await assert.rejects(pool.query("UPDATE posts SET published_at = '2026-10-14T11:00:00Z' WHERE id = $1", [undated]), /published_at follows a stored reading/);
  await withdrawPostReading(pool, { actorUserId: owner, scopeId, postId: undated, snapshotId: early.snapshotId });
  await edit(undated, { publishedAt: "2026-10-14T11:00:00Z" });
  // An edit and a reading at the same moment: whichever is second sees the first.
  for (let round = 0; round < 5; round += 1) {
    const postId = await newPost(x, "2026-10-15T09:00:00Z");
    await Promise.allSettled([edit(postId, { publishedAt: "2026-10-15T11:00:00Z" }), add(postId, "2026-10-15T10:00:00Z", { likes: "1" })]);
    assert.equal((await pool.query("SELECT 1 FROM posts JOIN post_snapshots s ON s.post_id = posts.id WHERE posts.id = $1 AND s.observed_at < posts.published_at", [postId])).rowCount, 0);
  }
  await pool.query("UPDATE posts SET external_post_id = 'taken-over' WHERE id = $1", [other]);
  await assert.rejects(edit(other, { name: "Mine" }), refused("CONFLICT", "NOT_BY_HAND"));
  await assert.rejects(removeManualPost(pool, { actorUserId: owner, scopeId, postId: other }), refused("CONFLICT", "NOT_BY_HAND"));
});

test("a removed post leaves every list and frees its name; the record stays in the export", async () => {
  const create = () => createManualPost(pool, { actorUserId: owner, scopeId, accountId: x, dedupKey: "Reused", publishedAt: "2026-10-16T09:00:00Z" });
  const { postId } = await create();
  await add(postId, "2026-10-16T10:00:00Z", { likes: "77" });
  const remove = (actorUserId = owner, scope = scopeId) => removeManualPost(pool, { actorUserId, scopeId: scope, postId });
  await assert.rejects(remove(member), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(remove(stranger, otherScope), refused("NOT_FOUND"));
  await remove();
  assert.deepEqual(await remove(), { postId, removed: true });
  assert.equal((await pool.query("SELECT 1 FROM audit_events WHERE action = 'post.remove' AND target_ids ? $1", [postId])).rowCount, 1);
  await assert.rejects(facts(postId), refused("NOT_FOUND"));
  await assert.rejects(add(postId, "2026-10-16T11:00:00Z", { likes: "78" }), refused("NOT_FOUND"));
  await assert.rejects(editManualPost(pool, { actorUserId: owner, scopeId, postId, changes: { name: "Back" } }), refused("NOT_FOUND"));
  const again = await create();
  assert.notEqual(again.postId, postId);
  await assert.rejects(create(), refused("CONFLICT", "NAME_TAKEN"));
  assert.deepEqual((await stored(again.postId)).length, 0);
  let text = "";
  for await (const piece of exportScope(pool, { actorUserId: owner, scopeId })) text += piece;
  const file = JSON.parse(text);
  assert.deepEqual(file.posts.filter((post: { name: string }) => post.name === "Reused").map((post: { deletionState: string }) => post.deletionState).sort(), ["ACTIVE", "DELETED"]);
  assert.equal(file.postReadings.filter((reading: { postId: string }) => reading.postId === postId).length, 1);
  assert.ok(file.postReadings.some((reading: { withdrawn: boolean; replaces: string | null }) => reading.withdrawn && reading.replaces));
});

test("followers by hand: one reading per time, corrected and withdrawn like posts, never mixed with collected ones", async () => {
  const accountId = (await createManualStub(pool, { actorUserId: owner, scopeId, platform: "instagram", displayHandle: "followed" })).accountId;
  const enter = (observedAt: string, followers: string, extra: object = {}) => addFollowerReading(pool, { actorUserId: owner, scopeId, accountId, observedAt, observationKey: `f-${names += 1}`, metrics: readCounts({ followers }, ["followers"]), ...extra });
  await assert.rejects(enter("2026-10-10T00:00:00Z", "1", { actorUserId: member }), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(enter("2026-10-10T00:00:00Z", "1", { actorUserId: stranger, scopeId: otherScope }), refused("NOT_FOUND"));
  await assert.rejects(enter("2026-10-10T00:00:00Z", ""), refused("VALIDATION_ERROR", "NO_COUNTS"));
  const first = await enter("2026-10-10T00:00:00Z", "1,000", { observationKey: "one" });
  assert.deepEqual(await enter("2026-10-10T00:00:00Z", "1000", { observationKey: "one" }), { snapshotId: first.snapshotId, created: false });
  await assert.rejects(enter("2026-10-10T00:00:00Z", "1001"), refused("CONFLICT", "READING_EXISTS"));
  const wrong = await enter("2026-10-12T00:00:00Z", "10500");
  const view = (knowledgeCutoffAt = new Date()) => audienceChange(pool, { actorUserId: member, scopeId, accountId, from: new Date("2026-10-09T00:00:00Z"), to: new Date("2026-10-20T00:00:00Z"), knowledgeCutoffAt });
  const before = new Date();
  assert.equal((await view()).net, "9500");
  const correct = (observationKey: string) => correctFollowerReading(pool, { actorUserId: owner, scopeId, accountId, snapshotId: wrong.snapshotId, observationKey, metrics: readCounts({ followers: "1050" }, ["followers"]) });
  const raced = await Promise.allSettled([correct("a"), correct("a"), correct("b")]);
  assert.equal(raced.flatMap((item) => item.status === "fulfilled" && item.value.created ? [1] : []).length, 1);
  const corrected = await view();
  assert.deepEqual([corrected.net, corrected.growthPercent, corrected.coverage], ["50", 5, { observations: 2, exactInstants: 2 }]);
  assert.equal((await view(before)).net, "9500");
  assert.deepEqual(corrected.observations.items.map((item) => [item.value, item.source.trust]), [["1000", "SELF_REPORTED"], ["1050", "SELF_REPORTED"]]);

  // A collected count is another source: the change is measured inside one source and never across the two.
  const binding = randomUUID();
  await pool.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'OFFICIAL_API', 't', 't', 'ACTIVE')", [binding, scopeId, accountId]);
  const official = (at: string, value: number) => pool.query(`INSERT INTO account_snapshots (id, scope_id, account_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, followers)
    SELECT $1::uuid, scope_id, account_id, $2, collection_run_id, $1::uuid::text, $3::timestamptz, $3::timestamptz, 'POINT_IN_TIME', 'OFFICIAL_API', 'API_VERIFIED', 't', metric_schema_version, 'EXACT', jsonb_build_object('followers', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', $4::text)), $4::bigint FROM account_snapshots WHERE id = $5`, [randomUUID(), binding, at, value, first.snapshotId]);
  await official("2026-10-13T00:00:00Z", 5000);
  const mixed = await view();
  assert.deepEqual([mixed.net, mixed.reason, mixed.end?.value], [null, "FEWER_THAN_TWO_COMPATIBLE_INSTANTS", "5000"]);
  await official("2026-10-14T00:00:00Z", 5010);
  assert.equal((await view()).net, "10");

  const latest = raced.flatMap((item) => item.status === "fulfilled" ? [item.value.snapshotId] : [])[0]!;
  await assert.rejects(withdrawFollowerReading(pool, { actorUserId: member, scopeId, accountId, snapshotId: latest }), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(withdrawFollowerReading(pool, { actorUserId: owner, scopeId, accountId: x, snapshotId: latest }), refused("NOT_FOUND"));
  await withdrawFollowerReading(pool, { actorUserId: owner, scopeId, accountId, snapshotId: latest });
  assert.deepEqual((await view()).observations.items.map((item) => item.value), ["1000", "5000", "5010"]);
});

test("each platform takes its own counts; Instagram ones are stored, imported, listed and exported apart", async () => {
  assert.deepEqual(countersFor("instagram"), ["likes", "replies", "reposts", "views", "reach", "shares", "saves"]);
  assert.deepEqual(countersFor("x"), ["impressions", "likes", "replies", "reposts", "quotes", "bookmarks"]);
  assert.deepEqual(countersFor("linkedin"), ["impressions", "likes", "replies", "reposts"]);
  const [one, two] = [await newPost(instagram, "2026-10-18T09:00:00Z"), await newPost(instagram, "2026-10-18T10:00:00Z")];
  for (const [postId, metric] of [[one, "impressions"], [one, "quotes"]] as const) await assert.rejects(add(postId, "2026-10-18T11:00:00Z", { [metric]: "1" }), refused("VALIDATION_ERROR", "UNSUPPORTED_COUNT", { metric }));
  const reading = await add(one, "2026-10-18T11:00:00Z", { likes: "10", replies: "2", reposts: "1", views: "900", reach: "700", shares: "6", saves: "8" });
  assert.deepEqual((await pool.query("SELECT views::text, reach::text, shares::text, saves::text, impressions FROM post_snapshots WHERE id = $1", [reading.snapshotId])).rows[0], { views: "900", reach: "700", shares: "6", saves: "8", impressions: null });
  await assert.rejects(pool.query("UPDATE post_snapshots SET shares = 7 WHERE id = $1", [reading.snapshotId]), /exact metric shares does not match/);
  await assert.rejects(pool.query("UPDATE post_snapshots SET saves = NULL WHERE id = $1", [reading.snapshotId]), /exact metric saves does not match/);

  const preview = (format: string, content: string) => previewImportBatch(pool, { actorUserId: owner, scopeId, accountId: instagram, format, content });
  const csv = `observed_at,post_id,observation_key,views,saves,likes\n2026-10-18T12:00:00Z,${two},a,"1,204",5,\n2026-10-18T13:00:00Z,${two},b,2K,,7\n2026-10-18T11:00:00Z,${one},c,1,,\n`;
  const checked = await preview(IMPORT_FORMAT_V2, csv);
  assert.deepEqual([checked.counters, checked.summary.additions, checked.summary.excluded], [["likes", "views", "saves"], 2, [{ row: 4, reason: "READING_EXISTS" }]]);
  assert.deepEqual(checked.additions[0]!.values, { likes: null, views: "1204", saves: "5" });
  await commitImportBatch(pool, { actorUserId: owner, scopeId, importId: checked.importId, expectedAdditions: 2, acceptExcluded: true });
  assert.equal((await preview(IMPORT_FORMAT_V2, csv)).summary.alreadyImported, 2);
  // The first format still means exactly its own columns, and the second refuses a column it does not know.
  await assert.rejects(preview(IMPORT_FORMAT, csv), refused("IMPORT_INVALID"));
  for (const header of ["post_id,observed_at,observation_key", "post_id,observed_at,observation_key,plays", "post_id,observed_at,likes", "post_id,observed_at,observation_key,likes,likes"]) await assert.rejects(preview(IMPORT_FORMAT_V2, `${header}\n${two},2026-10-18T14:00:00Z,k,1,1\n`), refused("IMPORT_INVALID"), header);
  const v1 = await preview(IMPORT_FORMAT, `post_id,observed_at,observation_key,likes,replies,reposts,impressions\n${two},2026-10-18T15:00:00Z,k,9,1,,\n${two},2026-10-18T16:00:00Z,l,9,1,,50\n`);
  assert.deepEqual([v1.formatVersion, v1.summary.additions, v1.summary.excluded], [IMPORT_FORMAT, 1, [{ row: 3, reason: "UNSUPPORTED_METRIC", column: "impressions" }]]);
  // An import overtaken by an entry at the same time stores nothing.
  const late = await preview(IMPORT_FORMAT_V2, `post_id,observed_at,observation_key,views\n${two},2026-10-18T17:00:00Z,z,5\n`);
  await add(two, "2026-10-18T17:00:00Z", { views: "6" });
  await assert.rejects(commitImportBatch(pool, { actorUserId: owner, scopeId, importId: late.importId, expectedAdditions: 1, acceptExcluded: false }), refused("CONFLICT"));

  const range = { actorUserId: owner, scopeId, accountId: instagram, from: new Date("2026-10-18T00:00:00Z"), to: new Date("2026-10-19T00:00:00Z"), knowledgeCutoffAt: new Date() };
  const total = (await scopeOverview(pool, range)).lifetime[0]!;
  // Views add up across posts. Reach counts people, so it has no total; neither is an impression or a rate.
  // The second post's newest reading holds views only, so its latest exact likes (7) and saves (5) are added (decision 0026).
  assert.deepEqual(total.metrics.map((metric) => [metric.metric, metric.total]), [["likes", "17"], ["replies", "2"], ["reposts", "1"], ["core_engagements", null], ["views", "906"], ["shares", "6"], ["saves", "13"]]);
  assert.equal(total.weightedEngagementRate.rate, null);
  const post = await facts(one);
  assert.deepEqual([post.metrics.views.value, post.metrics.reach.value, post.metrics.impressions.value, post.metrics.impressions.reason, post.engagement.rate, post.coreEngagement], ["900", "700", null, "UNSUPPORTED", null, null]);
  assert.equal(post.metrics.views.definition, "manual.views.cumulative");
});

test("a full post on every platform still gets a report: only its own counts become facts", async (context) => {
  const evidence = (postId: string) => withTransaction(pool, (client) => loadReportEvidence(client, { scopeId, subject: { type: "post", postId }, now: new Date() }));
  for (const platform of ["instagram", "x", "linkedin"]) {
    const { accountId } = await createManualStub(pool, { actorUserId: owner, scopeId, platform, displayHandle: `full_${platform}` });
    const names = countersFor(platform);
    let last = "";
    // Eleven earlier posts and this one, each with every count at 1, 3 and 6 hours: a comparison for every count and speed.
    for (let index = 0; index < 12; index += 1) {
      const published = Date.parse("2026-11-01T00:00:00Z") + index * 24 * H;
      last = (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: `full ${index}`, publishedAt: new Date(published).toISOString() })).postId;
      for (const [step, age] of [1, 3, 6].entries()) await add(last, new Date(published + age * H).toISOString(), Object.fromEntries(names.map((name, place) => [name, String(8_000_000_000_000_000 + (index + 1) * 1_234_567 * (step + 1) * (step + 1) + place * 17)])));
    }
    const { result } = await evidence(last);
    assert.ok(result.ok, `${platform}: ${result.ok ? "" : result.reason}`);
    const { facts: found } = result.bundle;
    for (const name of names) assert.deepEqual(found.filter((fact) => fact.metric === name).map((fact) => [fact.kind, fact.status]), [["COUNT", "AVAILABLE"], ["SPEED", "AVAILABLE"], ["SPEED_CHANGE", "AVAILABLE"], ["COUNT_COMPARISON", "AVAILABLE"], ["SPEED_COMPARISON", "AVAILABLE"]], `${platform} ${name}`);
    assert.ok(found.every((fact) => fact.metric.startsWith("core_engagements") || (names as string[]).includes(fact.metric)), platform);
    assert.ok(found.length <= EVIDENCE_LIMITS.facts, `${platform}: ${found.length} facts`);
    const bytes = Buffer.byteLength(JSON.stringify(modelInput(result.bundle)));
    assert.ok(bytes <= EVIDENCE_LIMITS.inputBytes, `${platform}: ${bytes} bytes`);
    context.diagnostic(`${platform}: ${found.length} of ${EVIDENCE_LIMITS.facts} facts, ${bytes} of ${EVIDENCE_LIMITS.inputBytes} bytes`);
    // The period of the whole account fits too.
    const period = await withTransaction(pool, (client) => loadReportEvidence(client, { scopeId, subject: { type: "account_period", accountId, from: "2026-11-01", to: "2026-11-14" }, now: new Date() }));
    assert.ok(period.result.ok, platform);
    if (platform === "instagram") assert.ok(!period.result.bundle.facts.some((fact) => /reach|impressions$/.test(fact.metric) && fact.kind !== "MISSING"));
  }
  // Counts nobody records are not listed as missing.
  const untouched = (await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "plain" })).accountId;
  const plain = await newPost(untouched, "2026-10-19T09:00:00Z");
  await add(plain, "2026-10-19T10:00:00Z", { likes: "3" });
  const { result } = await evidence(plain);
  assert.ok(result.ok && !result.bundle.facts.some((fact) => ["quotes", "bookmarks", "views"].includes(fact.metric)));
});

test("a quick update stores all rows or none, names each refused row, and marks what is due without a new tolerance", async () => {
  const { accountId } = await createManualStub(pool, { actorUserId: owner, scopeId, platform: "x", displayHandle: "quick" });
  const now = new Date("2026-11-10T12:00:00.000Z");
  const published = (hours: number) => new Date(now.getTime() - hours * H).toISOString();
  const make = async (hours: number | null, name: string) => (await createManualPost(pool, { actorUserId: owner, scopeId, accountId, dedupKey: name, publishedAt: hours === null ? null : published(hours), now })).postId;
  const [fresh1, day, dayDone, week, undated] = [await make(2, "new"), await make(23, "a day"), await make(25, "a day, read"), await make(168, "a week"), await make(null, "undated")];
  await add(dayDone, published(1.5), { likes: "4" }, { now });
  await add(week, published(168 - 27), { likes: "4" }, { now });
  const list = () => listQuickUpdate(pool, { actorUserId: member, scopeId, accountId, now });
  const listed = await list();
  const states = Object.fromEntries(listed.posts.map((post) => [post.name, [post.due, ...post.comparable.map((age) => age.state)]]));
  // 23.5 h counts as a day old (within 2 h); 27 h does not, so that post missed its first day.
  assert.deepEqual(states, { new: [false, "UPCOMING", "UPCOMING"], "a day": [true, "DUE", "UPCOMING"], "a day, read": [false, "DONE", "UPCOMING"], "a week": [true, "MISSED", "DUE"], undated: [false] });
  assert.deepEqual(listed.posts.slice(0, 2).map((post) => post.due), [true, true]);
  assert.deepEqual(listed.posts.find((post) => post.postId === dayDone)?.latest?.counts, { likes: "4" });

  const save = (posts: Array<{ postId: string; values: Record<string, unknown> }>, extra: object = {}) => saveQuickUpdate(pool, { actorUserId: owner, scopeId, accountId, observedAt: now.toISOString(), observationKey: "quick-1", posts, now, ...extra });
  const elsewhere = await newPost();
  const total = async () => (await pool.query("SELECT count(*)::int AS n FROM post_snapshots WHERE account_id = $1", [accountId])).rows[0].n;
  await assert.rejects(save([{ postId: day, values: { likes: "10" } }], { actorUserId: member }), refused("INSUFFICIENT_ROLE"));
  await assert.rejects(save([{ postId: day, values: { likes: "10" } }], { actorUserId: stranger, scopeId: otherScope }), refused("NOT_FOUND"));
  await assert.rejects(save([{ postId: day, values: { likes: " " } }]), refused("VALIDATION_ERROR", "NO_COUNTS"));
  await assert.rejects(save([{ postId: day, values: { likes: "10" } }, { postId: week, values: { likes: "1,2" } }, { postId: elsewhere, values: { likes: "1" } }, { postId: fresh1, values: { views: "1" } }]), refused("VALIDATION_ERROR", "ROWS_REFUSED", {
    rows: [{ postId: week, reason: "INVALID_COUNT", metric: "likes" }, { postId: elsewhere, reason: "NOT_FOUND" }, { postId: fresh1, reason: "UNSUPPORTED_COUNT", metric: "views" }],
  }));
  assert.equal(await total(), 2);
  const rows = [{ postId: day, values: { likes: "1,010", replies: "" } }, { postId: week, values: { likes: "20", impressions: "1.2K" } }, { postId: undated, values: { likes: "3" } }, { postId: fresh1, values: { likes: "" } }];
  const both = await Promise.all([save(rows), save(rows)]);
  assert.deepEqual(both.map((result) => result.stored + result.alreadyStored), [3, 3]);
  assert.equal(both[0]!.stored + both[1]!.stored, 3);
  assert.equal(await total(), 5);
  assert.ok((await list()).posts.every((post) => !post.due));
  await assert.rejects(save([{ postId: day, values: { likes: "11" } }], { observationKey: "quick-2" }), refused("VALIDATION_ERROR", "ROWS_REFUSED"));
});

test("an existing database is upgraded in place: its readings, names and imports keep working", async () => {
  const old = await fresh("irl_manual_entry_upgrade");
  try {
    const folder = join(root, "packages/database/prisma/migrations");
    const migrations = readdirSync(folder).filter((name) => /^\d/.test(name)).sort();
    const added = migrations.indexOf("20261223100000_manual_entry");
    for (const name of migrations.slice(0, added)) await old.query(readFileSync(join(folder, name, "migration.sql"), "utf8"));
    await old.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', $1)", [TRACKING]);
    const person = await user(old, "existing");
    const { scopeId: scope } = await createWorkspace(old, { ownerUserId: person, name: "Existing" });
    const [account, binding, run, post, gone, reading, revision] = Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];
    // Reddit accounts could be added before; they stay.
    await old.query("INSERT INTO scope_accounts (id, scope_id, platform, display_handle, identity_status, connection_status, eligible_posts_since) VALUES ($1, $2, 'reddit', '@old', 'UNVERIFIED', 'MANUAL_ONLY', $3)", [account, scope, TRACKING]);
    await old.query("INSERT INTO collector_bindings (id, scope_id, account_id, source_kind, adapter_version, capability_version, status) VALUES ($1, $2, $3, 'MANUAL', 'manual-1', 'manual-1', 'ACTIVE')", [binding, scope, account]);
    await old.query("INSERT INTO collection_runs (id, scope_id, account_id, trigger, idempotency_key, generation, state) VALUES ($1, $2, $3, 'MANUAL', 'old', 1, 'SUCCEEDED')", [run, scope, account]);
    await old.query("INSERT INTO posts (id, scope_id, account_id, manual_dedup_key, published_at, discovered_at, metadata_source, deletion_state) VALUES ($1, $2, $3, 'kept', '2026-10-10T00:00:00Z', now(), 'MANUAL', 'ACTIVE'), ($4, $2, $3, 'gone', '2026-10-10T00:00:00Z', now(), 'MANUAL', 'DELETED')", [post, scope, account, gone]);
    const insert = (id: string, likes: number, collected: string, supersedes: string | null) => old.query(`INSERT INTO post_snapshots (id, scope_id, account_id, post_id, binding_id, collection_run_id, observation_key, observed_at, collected_at, measurement_kind, source_kind, trust, source_version, metric_schema_version, quality, metric_metadata, likes, supersedes_snapshot_id)
      VALUES ($1::uuid, $2, $3, $4, $5, $6, $1::uuid::text, '2026-10-10T05:00:00Z', $7, 'LIFETIME', 'MANUAL', 'SELF_REPORTED', 'manual', 'observation-manual-stub-v1', 'EXACT', jsonb_build_object('likes', jsonb_build_object('availability', 'PRESENT', 'quality', 'EXACT', 'value', $8::text)), $8::bigint, $9)`, [id, scope, account, post, binding, run, collected, likes, supersedes]);
    await insert(reading, 100, "2026-10-10T05:00:00Z", null);
    await insert(revision, 10, "2026-10-10T06:00:00Z", reading);
    await old.query("INSERT INTO import_batches (id, scope_id, account_id, format_version, content_hash, requested_by_user_id, state, rows, summary, expires_at) VALUES ($1, $2, $3, 'irl-import-csv-v1', 'h', $4, 'PREVIEWED', $5::jsonb, '{\"excluded\":[]}', now() + interval '1 hour')",
      [randomUUID(), scope, account, person, JSON.stringify([{ row: 2, postId: post, observedAt: "2026-10-10T07:00:00.000Z", observationKey: "waiting", metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "12" }] }])]);

    for (const name of migrations.slice(added)) await old.query(readFileSync(join(folder, name, "migration.sql"), "utf8"));
    const value = async () => (await loadPostAnalytics(old, { actorUserId: person, scopeId: scope, postId: post, asOf: new Date(), knowledgeCutoffAt: new Date() })).value;
    assert.equal(await value(), "10");
    // An import checked before the upgrade can still be stored.
    const waiting = (await old.query("SELECT id FROM import_batches")).rows[0].id;
    assert.equal((await commitImportBatch(old, { actorUserId: person, scopeId: scope, importId: waiting, expectedAdditions: 1, acceptExcluded: false })).inserted, 1);
    assert.equal(await value(), "12");
    await correctPostReading(old, { actorUserId: person, scopeId: scope, postId: post, snapshotId: revision, observationKey: "after", metrics: counts({ likes: "11" }) });
    await createManualPost(old, { actorUserId: person, scopeId: scope, accountId: account, dedupKey: "gone" });
    await assert.rejects(createManualPost(old, { actorUserId: person, scopeId: scope, accountId: account, dedupKey: "kept" }), refused("CONFLICT", "NAME_TAKEN"));
    // Erasure still removes everything, corrections, withdrawals and follower counts included.
    await withdrawPostReading(old, { actorUserId: person, scopeId: scope, postId: post, snapshotId: (await old.query("SELECT id FROM post_snapshots WHERE likes = 11")).rows[0].id });
    const follower = await addFollowerReading(old, { actorUserId: person, scopeId: scope, accountId: account, observedAt: "2026-10-11T00:00:00Z", observationKey: "f", metrics: readCounts({ followers: "5" }, ["followers"]) });
    await withdrawFollowerReading(old, { actorUserId: person, scopeId: scope, accountId: account, snapshotId: follower.snapshotId });
    assert.equal((await old.query("SELECT erase_scope($1, now()) AS done", [scope])).rows[0].done, true);
    assert.equal((await old.query("SELECT (SELECT count(*) FROM post_snapshots) + (SELECT count(*) FROM account_snapshots) + (SELECT count(*) FROM posts) AS n")).rows[0].n, "0");
  } finally { await old.end(); }
});
