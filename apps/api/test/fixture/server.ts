import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Controller, Get, Module, Post, Query, Res } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import { loadOperatorConfig } from "@ca/config";
import { ContractError } from "@ca/contracts";
import { FIXTURE_COLLECTORS, X_PRICING_VERSION, LIVE_X_COLLECTOR, createCollectorRegistry, fixtureCollectorRuntime, fixtureXIdentity, productionReportRuntime } from "@ca/domain";
import { beginOAuthAttempt, createSession, credentialKeyring, saveXLogin, sessionCookie } from "@ca/identity";
import { CONTROLLERS } from "../../src/app.module.js";
import { COLLECTOR_REGISTRY, X_IDENTITY } from "../../src/collector-registry.js";
import { configureApp } from "../../src/configure.js";
import { ApiDatabase } from "../../src/database.service.js";
import { REPORT_RUNTIME } from "../../src/report-runtime.js";
import { reportWriter } from "./report-writer.js";
import { seedFixture, type FixtureIds } from "./seed.js";

// The real API with three test-only additions: a sign-in that skips Google, a per-scope delay, and a collector
// registry in which the fixture source is on. It lives in test/, is never built into dist, and refuses any
// database that is not named irl_fixture*.
const databaseName = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/none").pathname.slice(1);
if (!databaseName.startsWith("irl_fixture") || process.env.NODE_ENV === "production") throw new Error("the fixture server needs a disposable irl_fixture* database");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const writer = reportWriter(pool);
let ids: FixtureIds;
const delays = new Map<string, number>();
let scopeListFails = false;

@Controller()
class FixtureController {
  @Get("fixture/login")
  async login(@Query("as") person: string, @Res() response: { setHeader(name: string, value: string): void; redirect(url: string): void }): Promise<void> {
    const userId = ids.users[person];
    if (!userId) throw new ContractError("NOT_FOUND");
    const client = await pool.connect();
    try {
      const session = await createSession(client, { userId, authenticationDomain: "example.com" });
      response.setHeader("set-cookie", sessionCookie(session.token, false));
      response.redirect("/scopes");
    } finally { client.release(); }
  }
  /** Saves a login on an account as the X callback does, with an invented token for the given profile number. */
  @Post("fixture/x-login")
  async xLogin(@Query("as") person: string, @Query("scope") scopeId: string, @Query("account") accountId: string, @Query("profile") profile: string) {
    const config = loadOperatorConfig(), actorUserId = ids.users[person]!, sessionId = randomUUID();
    const started = await beginOAuthAttempt(pool, { actorUserId, sessionId, scopeId, provider: "x", intendedAccountId: accountId, returnPath: `/scopes/${scopeId}/accounts`, encryptionKey: config.credentialEncryptionKey });
    await saveXLogin(pool, {
      state: started.state, code: "fixture", actorUserId, sessionId, clientId: "fixture", clientSecret: "fixture", redirectUri: config.appBaseUrl,
      keyring: credentialKeyring({ activeKeyId: config.credentialEncryptionKeyId, activeKey: config.credentialEncryptionKey, previousKeys: null }),
      fetchImpl: (async () => Response.json({ access_token: `fixture-token-${profile}`, refresh_token: "fixture-renew", expires_in: 7200, scope: "tweet.read users.read offline.access" })) as typeof fetch,
    });
    return { ok: true };
  }
  /** Records a free allowance the live rules accept. */
  @Post("fixture/x-allowance")
  async xAllowance() {
    await pool.query("INSERT INTO provider_allowances (id, provider, funding, total_units, expires_at, recharge_off_checked_at, pricing_version, evidence_source) VALUES ($1, 'x', 'FREE_GRANT', 140, '2999-01-01T00:00:00Z', now(), $2, 'OPERATOR')", [randomUUID(), X_PRICING_VERSION]);
    return { ok: true };
  }
  /** Slows every request that names this scope, so a journey can leave before the answer arrives. */
  @Post("fixture/delay")
  delay(@Query("scope") scope: string, @Query("ms") ms: string) {
    delays.set(scope, Number(ms));
    return { ok: true };
  }
  /** Fails only the scope list, so a journey can see a page whose shell could not load. */
  @Post("fixture/scope-list")
  scopeList(@Query("fail") fail: string) {
    scopeListFails = fail === "true";
    return { ok: true };
  }
  /** Runs every queued report once with the fixture model: ok, number (an invented number), lost, or hold. */
  @Post("fixture/reports")
  reports(@Query("mode") mode = "ok") { return writer.run(mode); }
  @Post("fixture/reports/release")
  releaseReport() { return writer.release(); }
  /** Sets the installation's AI ceilings: requests in all, and calls at one time. */
  @Post("fixture/ai-limit")
  async aiLimit(@Query("requests") requests = "100", @Query("active") active = "5") {
    await pool.query(
      `INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version)
       SELECT $1, '[]', '15 minutes', 100, 1000, $2, 10000000, $3, 100000000, 'fixture-price-1', max(effective_version) + 1 FROM usage_policies`, [randomUUID(), Number(requests), Number(active)]);
    return { ok: true };
  }
  @Get("fixture/reports/calls")
  reportCalls() { return writer.calls(); }
}

/** Answers as X would for the token of a seeded login: `fixture-token-<profile number>`, and one known post. */
const identity = fixtureXIdentity(async ({ url, accessToken }) => {
  const id = accessToken.replace("fixture-token-", "");
  const body = url.includes("/users/me") ? { data: { id, username: `profile_${id}`, name: `Profile ${id}` } }
    : { data: [{ id: "9001", author_id: id, created_at: "2026-12-01T00:00:00.000Z", public_metrics: { like_count: 1 } }], meta: { result_count: 1 } };
  return { status: 200, headers: new Headers(), body: JSON.stringify(body) };
});

const reads = FIXTURE_COLLECTORS.find((item) => item.capabilityVersion === "fixture-read-complete")!;
@Module({
  controllers: [...CONTROLLERS, FixtureController],
  providers: [ApiDatabase, { provide: COLLECTOR_REGISTRY, useValue: createCollectorRegistry([LIVE_X_COLLECTOR, fixtureCollectorRuntime({ adapterVersion: "fixture-1", definition: reads })], { allowFixtures: true, nodeEnv: "test" }) },
    { provide: X_IDENTITY, useValue: process.env.IRL_FIXTURE_X_CHECK === "off" ? null : identity },
    { provide: REPORT_RUNTIME, useValue: process.env.IRL_FIXTURE_AI === "off" ? productionReportRuntime(loadOperatorConfig()) : writer.runtime }],
})
class FixtureModule {}

const app = await NestFactory.create<NestExpressApplication>(FixtureModule, { logger: ["error", "warn"] });
configureApp(app);
app.use((request: { url: string }, response: { status(code: number): { json(body: unknown): void } }, next: () => void) => {
  if (scopeListFails && request.url === "/api/v1/scopes") { response.status(503).json({ code: "SERVICE_UNAVAILABLE" }); return; }
  const wait = [...delays].find(([scope]) => request.url.includes(scope))?.[1] ?? 0;
  if (wait > 0) setTimeout(next, wait); else next();
});
await app.init();
const existing = await pool.query("SELECT count(*)::int AS count FROM users");
if (existing.rows[0].count > 0) throw new Error("the fixture database is not empty");
const now = new Date(Math.floor(Date.now() / 60_000) * 60_000);
ids = await seedFixture(pool, now);
if (process.env.IRL_FIXTURE_IDS) writeFileSync(process.env.IRL_FIXTURE_IDS, JSON.stringify(ids));
// For a person clicking through `pnpm fixture:app`: queued reports are written after a moment.
if (process.env.IRL_FIXTURE_WRITE_REPORTS === "true") setInterval(() => void writer.run("ok").catch(() => undefined), 2000);
await app.listen(Number(process.env.PORT ?? 3101), "127.0.0.1");
process.stdout.write("fixture api ready\n");
