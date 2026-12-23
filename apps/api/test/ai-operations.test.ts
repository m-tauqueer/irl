import "reflect-metadata";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { NestFactory } from "@nestjs/core";
import pg from "pg";
import { API_PREFIX } from "@ca/contracts";
import { fixtureReportRuntime } from "@ca/domain";
import { addManualObservation, createManualPost, createManualStub, createSession, createWorkspace, saveAnalysisReport, sessionCookie } from "@ca/identity";
import { requestReport, startQueueSender } from "@ca/queue";

// P07.S03.T03: the production API module and the built worker process with real operator settings. The key is invented,
// and every process that could reach a provider has its network replaced by a recorder.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_api_ai_operations";
const databaseUrl = new URL(adminUrl);
databaseUrl.pathname = `/${databaseName}`;
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const NO_AI = {
  NODE_ENV: "production", DATABASE_URL: databaseUrl.toString(), APP_BASE_URL: "https://irl.example", API_BASE_URL: "http://127.0.0.1:3001",
  INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z", SESSION_SECRET: "s".repeat(32), CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), CREDENTIAL_ENCRYPTION_KEY_ID: "fixture",
  GOOGLE_CLIENT_ID: "fixture-client", GOOGLE_CLIENT_SECRET: "fixture-secret", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
};
/** What an installation set up earlier may already have: AI on, a provider, a model and a key. */
const EXISTING = { ...NO_AI, AI_ENABLED: "true", AI_PROVIDER: "claude", AI_MODEL: "model-a", AI_API_KEY: "invented-key" };
const AI_KEYS = ["AI_ENABLED", "AI_PROVIDER", "AI_MODEL", "AI_API_KEY", "AI_LIVE_DISPATCH"];

let pool: pg.Pool, cookie = "", userId = "", scopeId = "";
const posts: string[] = [];
const directory = mkdtempSync(join(tmpdir(), "irl-ai-operations-"));
const original = { ...process.env };
before(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: databaseUrl.toString() }, stdio: "pipe" });
  pool = new pg.Pool({ connectionString: databaseUrl.toString(), max: 4 });
  await pool.query("INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ('00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00Z')");
  userId = randomUUID();
  await pool.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', 'ops', 'ops@example.com', 'example.com')", [userId]);
  scopeId = (await createWorkspace(pool, { ownerUserId: userId, name: "Operations" })).scopeId;
  const { accountId } = await createManualStub(pool, { actorUserId: userId, scopeId, platform: "x", displayHandle: "ops" });
  for (const name of ["one", "two", "three"]) {
    const { postId } = await createManualPost(pool, { actorUserId: userId, scopeId, accountId, dedupKey: name, publishedAt: "2026-06-01T00:00:00.000Z" });
    await addManualObservation(pool, { actorUserId: userId, scopeId, accountId, postId, observedAt: "2026-06-01T04:00:00.000Z", collectedAt: "2026-06-01T04:00:00.000Z", observationKey: `reading-${name}`, metrics: [{ name: "likes", availability: "PRESENT", quality: "EXACT", value: "12" }] } as Parameters<typeof addManualObservation>[1]);
    posts.push(postId);
  }
  // Every ceiling is open and the price list is current, so only the switches can stop a call.
  await pool.query("INSERT INTO ai_rate_cards (id, provider, model, version, currency, input_micros_per_million_tokens, output_micros_per_million_tokens, valid_until) VALUES ($1, 'claude', 'model-a', 'p1', 'USD', 5000000, 25000000, '2999-01-01T00:00:00Z')", [randomUUID()]);
  await limits(100_000_000, 1);
  const client = await pool.connect();
  try { cookie = sessionCookie((await createSession(client, { userId, authenticationDomain: "example.com" })).token, false).split(";")[0]!; } finally { client.release(); }
});
after(async () => { await pool.end(); rmSync(directory, { recursive: true, force: true }); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
const limits = (money: number, version: number) => pool.query("INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version) VALUES ($1, '[]', '15 minutes', 100, 10000000, 5, $2, 'p1', $3)", [randomUUID(), money, version]);
const stored = async () => (await pool.query("SELECT ((SELECT count(*) FROM report_requests) + (SELECT count(*) FROM budget_reservations))::int AS count")).rows[0].count as number;

/** The production module with this environment. Returns the answers and every address the process tried to reach. */
async function withApi<T>(env: Record<string, string>, use: (send: (path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: Record<string, never> }>) => Promise<T>): Promise<{ result: T; reached: string[] }> {
  for (const key of AI_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  const { AppModule } = await import("../src/app.module.js");
  const { configureApp } = await import("../src/configure.js");
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app as never);
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  const network = globalThis.fetch;
  const reached: string[] = [];
  globalThis.fetch = async (url, init) => { if (!String(url).startsWith(base)) { reached.push(String(url)); throw new Error("blocked"); } return network(url, init); };
  try {
    const result = await use(async (path, body, headers = {}) => {
      const response = await fetch(`${base}/${API_PREFIX.replace(/^\//, "")}/scopes/${scopeId}${path}`, { headers: { cookie, origin: "https://irl.example", "content-type": "application/json", ...headers }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() as Record<string, never> };
    });
    return { result, reached };
  } finally { globalThis.fetch = network; await app.close(); }
}

test("without a key the installation starts, analytics works, and a report is refused with its reason", async () => {
  const { reached } = await withApi(NO_AI, async (send) => {
    const analytics = await send(`/posts/${posts[0]}/analytics`);
    assert.deepEqual([analytics.status, (analytics.body as { value?: string }).value], [200, "12"]);
    assert.equal((await send("/overview")).status, 200);
    const reports = await send("/reports");
    assert.deepEqual((reports.body as { availability?: unknown }).availability, { status: "OFF", reason: "AI_DISABLED" });
    const asked = await send("/reports", { postId: posts[0], requestIdentity: "a" });
    assert.deepEqual([asked.status, (asked.body as { code?: string }).code], [409, "CAPABILITY_UNAVAILABLE"]);
  });
  assert.deepEqual(reached, []);
  assert.equal(await stored(), 0);
});

test("an existing AI_ENABLED=true setup refuses in the API, with open ceilings, and never shows its key", async () => {
  const { reached } = await withApi(EXISTING, async (send) => {
    const reports = await send("/reports");
    assert.deepEqual((reports.body as { availability?: unknown }).availability, { status: "OFF", reason: "LIVE_DISPATCH_OFF" });
    assert.equal(JSON.stringify(reports.body).includes("invented-key"), false);
    assert.equal((await send("/reports", { postId: posts[0], requestIdentity: "b" })).status, 409);
  });
  assert.deepEqual(reached, []);
  assert.equal(await stored(), 0);
});

test("a stored report is deleted through the API while AI is off, by those who may, and a repeat is harmless", async () => {
  const { reportId } = await saveAnalysisReport(pool, { actorUserId: userId, scopeId, postId: posts[0]!, asOf: new Date("2026-06-02T00:00:00Z"), knowledgeCutoffAt: new Date() });
  const sign = async (name: string, member: boolean) => {
    const id = randomUUID(), client = await pool.connect();
    try {
      await client.query("INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES ($1, 'https://accounts.google.com', $2, $2 || '@example.com', 'example.com')", [id, name]);
      if (member) await client.query("INSERT INTO memberships (scope_id, user_id, role, status) VALUES ($1, $2, 'MEMBER', 'ACTIVE')", [scopeId, id]);
      return { cookie: sessionCookie((await createSession(client, { userId: id, authenticationDomain: "example.com" })).token, false).split(";")[0]! };
    } finally { client.release(); }
  };
  const member = await sign("member", true), stranger = await sign("stranger", false);
  const { reached } = await withApi(NO_AI, async (send) => {
    const remove = async (headers: Record<string, string> = {}, id = reportId) => { const { status, body } = await send(`/reports/${id}/delete`, {}, headers); return [status, (body as { code?: string; status?: string }).code ?? (body as { status?: string }).status]; };
    assert.deepEqual(await remove(stranger), [403, "FORBIDDEN_SCOPE"]);
    assert.deepEqual(await remove(member), [403, "INSUFFICIENT_ROLE"]);
    assert.deepEqual(await remove({ cookie: "none=1" }), [401, "UNAUTHENTICATED"]);
    assert.ok(Number((await remove({ origin: "https://elsewhere.example" }))[0]) >= 400, "another site cannot send it");
    assert.deepEqual(await remove({}, randomUUID()), [404, "NOT_FOUND"]);
    assert.deepEqual(await remove({}, "not-an-id"), [400, "VALIDATION_ERROR"]);
    assert.equal((await send(`/reports/${reportId}`, undefined, member)).status, 200, "nothing was removed so far");
    assert.deepEqual((await remove())[1], "DELETED");
    assert.deepEqual((await remove())[1], "ALREADY_GONE");
    assert.equal((await send(`/reports/${reportId}`)).status, 404);
  });
  assert.deepEqual(reached, []);
});

/** Runs the built worker with this environment until the request ends. Before any code loads, the recorder replaces
 * fetch and refuses every socket that leaves this machine. */
async function withWorker(env: Record<string, string>, requestId: string): Promise<{ outcome: string; reached: string; output: string }> {
  const log = join(directory, `${requestId}.log`), hook = join(directory, `${requestId}.mjs`);
  writeFileSync(hook, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, "loaded\\n"); import net from "node:net"; const connect = net.Socket.prototype.connect; net.Socket.prototype.connect = function (...args) { const to = args.flat().find((item) => item && typeof item === "object" && "port" in item); if (to && !["127.0.0.1", "localhost", undefined].includes(to.host)) { appendFileSync(${JSON.stringify(log)}, "socket " + to.host + "\\n"); throw new Error("blocked"); } return connect.apply(this, args); }; globalThis.fetch = async (url) => { appendFileSync(${JSON.stringify(log)}, String(url) + "\\n"); throw new Error("blocked"); };`);
  let output = "";
  const worker = spawn(process.execPath, ["--import", hook, join(root, "apps/worker/dist/main.js")], { cwd: directory, env: { PATH: process.env.PATH ?? "", ...env } });
  worker.stdout.on("data", (chunk) => { output += String(chunk); });
  worker.stderr.on("data", (chunk) => { output += String(chunk); });
  try {
    for (let wait = 0; wait < 150; wait += 1) {
      const row = (await pool.query("SELECT state, failure_code FROM report_requests WHERE id = $1", [requestId])).rows[0];
      if (row.state === "FAILED" || row.state === "READY") {
        assert.ok(existsSync(log), "the network recorder was not loaded");
        return { outcome: `${row.state}:${row.failure_code}`, reached: readFileSync(log, "utf8"), output };
      }
      assert.equal(worker.exitCode, null, output);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the worker did not finish the report: ${output}`);
  } finally {
    if (worker.exitCode === null) { const ended = new Promise((resolve) => worker.once("exit", resolve)); worker.kill("SIGTERM"); await ended; }
  }
}

test("the built worker sends nothing for a waiting report without the opt-in, or with it and no money ceiling; one blocked call shows the recorder works", async () => {
  process.env.NODE_ENV = "test";
  const sender = await startQueueSender(databaseUrl.toString());
  const runtime = fixtureReportRuntime({ provider: "claude", model: "model-a", respond: async () => ({ delivery: "NOT_SENT" }) });
  const ask = async (postId: string) => (await requestReport(pool, sender.boss, { actorUserId: userId, scopeId, subject: { type: "post", postId }, requestIdentity: randomUUID(), runtime })).requestId!;
  try {
    const first = await withWorker(EXISTING, await ask(posts[0]!));
    assert.deepEqual([first.outcome, first.reached], ["FAILED:AI_OFF", "loaded\n"]);
    const none = await withWorker(NO_AI, await ask(posts[1]!));
    assert.deepEqual([none.outcome, none.reached], ["FAILED:AI_OFF", "loaded\n"]);
    const third = await ask(posts[2]!);
    await limits(0, 2);
    const closed = await withWorker({ ...EXISTING, AI_LIVE_DISPATCH: "true" }, third);
    assert.deepEqual([closed.outcome, closed.reached], ["FAILED:LIMIT_REACHED", "loaded\n"]);
    // The recorder does see a call when everything is open, so the silence above means something. The call is blocked here.
    await limits(100_000_000, 3);
    const open = await withWorker({ ...EXISTING, AI_LIVE_DISPATCH: "true" }, await ask(posts[2]!));
    assert.deepEqual([open.outcome, open.reached], ["FAILED:UNCERTAIN", "loaded\nhttps://api.anthropic.com/v1/messages\n"]);
    for (const { output } of [first, none, closed, open]) assert.equal(output.includes("invented-key"), false);
  } finally { await sender.stop(); }
});
