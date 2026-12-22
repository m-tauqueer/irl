import { appendFileSync, readFileSync } from "node:fs";
import { FIXTURE_COLLECTORS, ProviderCallError, createCollectorRegistry, fixtureCollectorRuntime, type PostMetricsResponse } from "@ca/domain";
import { openPool } from "@ca/database";
import { connectionLossLogger } from "@ca/observability";
import { collectionHandlers, startCommandWorker } from "@ca/queue";

// A real worker process with a fixture provider, so a test can kill it, cut its database or change what the
// provider answers. The mode is read on every call; each call is written down before it is answered.
const { DATABASE_URL: databaseUrl = "", FIXTURE_MODE_FILE: modeFile = "", FIXTURE_CALLS_FILE: callsFile = "" } = process.env;
if (!new URL(databaseUrl).pathname.startsWith("/irl_api_restart")) throw new Error("the fixture worker needs its disposable database");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mode = () => readFileSync(modeFile, "utf8").trim();

const runtime = fixtureCollectorRuntime({
  adapterVersion: "fixture-1",
  definition: FIXTURE_COLLECTORS.find((item) => item.capabilityVersion === "fixture-read-complete")!,
  fetchPostMetrics: async (_context, request): Promise<PostMetricsResponse> => {
    const answer = mode();
    appendFileSync(callsFile, `${answer}\n`);
    // The database goes away while the provider is answering; the mode set meanwhile is the answer.
    if (answer === "cut") { while (mode() === "cut") await wait(20); if (mode() === "throttle") throw new ProviderCallError(429, 600); }
    if (answer === "hold") return new Promise(() => undefined);
    if (answer === "throttle") throw new ProviderCallError(429, 600);
    if (answer === "revoked") throw new ProviderCallError(401);
    if (answer === "leak") throw new Error("Bearer fixture-access-secret was refused");
    const observedAt = new Date();
    return { observedAt, reportedUnits: null, posts: request.externalPostIds.map((id) => ({ externalPostId: id, observationKey: `${id}@${observedAt.toISOString()}`, metrics: request.fields.map((name) => ({ name, availability: "PRESENT" as const, quality: "EXACT" as const, value: "7" })) })) };
  },
});
const pool = openPool({ connectionString: databaseUrl, max: 4 }, connectionLossLogger("worker"));
await startCommandWorker(databaseUrl, {
  checkExpiredEverySeconds: 1,
  handlers: collectionHandlers({ pool, registry: createCollectorRegistry([runtime], { allowFixtures: true, nodeEnv: "test" }), paidCollectionEnabled: false, workerId: "worker:fixture", callTimeoutMs: 20_000, leaseMarginMs: 1000 }),
});
process.stdout.write("fixture worker ready\n");
