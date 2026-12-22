import { hostname } from "node:os";
import { loadOperatorConfig } from "@ca/config";
import { PRODUCT_NAME } from "@ca/contracts";
import { openPool } from "@ca/database";
import { startRetentionSweeper } from "@ca/identity";
import { productionCollectorRegistry, productionReportRuntime } from "@ca/domain";
import { connectionLossLogger } from "@ca/observability";
import { REPORT_SHUTDOWN_MS, collectionHandlers, reportFailures, reportHandlers, startCollectionScheduler, startCommandWorker, startQueueSender, startReportSweeper } from "@ca/queue";

const config = loadOperatorConfig();
// Production wiring resolves only reviewed live collectors. The live X collector refuses every call until the
// real X gate passes, so scheduled collection plans nothing and handlers fail closed; no fixture is reachable.
const registry = productionCollectorRegistry();
// Off unless the operator set both AI_ENABLED and AI_LIVE_DISPATCH (decision 0019). Without both, a queued report
// ends as "AI off" and nothing is sent. This factory takes no transport, so no fixture is reachable.
const reports = productionReportRuntime(config);
const workerId = `worker:${hostname().slice(0, 64)}:${process.pid}`;
const pool = openPool({ connectionString: config.databaseUrl, max: 6 }, connectionLossLogger("worker"));
const collection = { pool, registry, paidCollectionEnabled: config.paidCollectionEnabled, workerId };
const worker = await startCommandWorker(config.databaseUrl, {
  allowedHostedDomains: config.googleAllowedHostedDomains,
  handlers: { ...collectionHandlers(collection), ...reportHandlers({ pool, runtime: reports, allowedHostedDomains: config.googleAllowedHostedDomains }) },
  failures: reportFailures({ pool }),
});
const sender = await startQueueSender(config.databaseUrl, "worker");
const scheduler = startCollectionScheduler({ ...collection, boss: sender.boss, intervalMs: 60_000 });
const retention = startRetentionSweeper({ pool, intervalMs: 60 * 60_000, onError: connectionLossLogger("worker") });
const sweeper = startReportSweeper({ pool, intervalMs: 60_000 });

process.stdout.write(`${PRODUCT_NAME} worker ready\n`);

async function shutdown(): Promise<void> {
  await scheduler.stop();
  await sweeper.stop();
  await retention.stop();
  await worker.shutdown({ timeoutMs: REPORT_SHUTDOWN_MS });
  await sender.stop();
  await pool.end();
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
