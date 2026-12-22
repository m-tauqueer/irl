import { hostname } from "node:os";
import { loadOperatorConfig } from "@ca/config";
import { PRODUCT_NAME } from "@ca/contracts";
import { openPool } from "@ca/database";
import { credentialKeyring, startRetentionSweeper } from "@ca/identity";
import { productionCollectorRegistry, productionReportRuntime } from "@ca/domain";
import { connectionLossLogger } from "@ca/observability";
import { REPORT_SHUTDOWN_MS, collectionHandlers, reportFailures, reportHandlers, startCollectionScheduler, startCommandWorker, startQueueSender, startReportSweeper, xSessions } from "@ca/queue";

const config = loadOperatorConfig();
// Production wiring resolves only reviewed live collectors; no fixture is reachable. Without X_LIVE_READS=true the X
// collector refuses every call, so nothing is planned (decision 0023). LinkedIn and Instagram always refuse.
const registry = productionCollectorRegistry(config);
// Off unless the operator set both AI_ENABLED and AI_LIVE_DISPATCH (decision 0019). Without both, a queued report
// ends as "AI off" and nothing is sent. This factory takes no transport, so no fixture is reachable.
const reports = productionReportRuntime(config);
const workerId = `worker:${hostname().slice(0, 64)}:${process.pid}`;
const pool = openPool({ connectionString: config.databaseUrl, max: 6 }, connectionLossLogger("worker"));
const keyring = credentialKeyring({ activeKeyId: config.credentialEncryptionKeyId, activeKey: config.credentialEncryptionKey, previousKeys: config.credentialEncryptionPreviousKeys ?? null });
const collection = {
  pool, registry, paidCollectionEnabled: config.paidCollectionEnabled, workerId,
  ...(config.xLiveReads && config.xClientId && config.xClientSecret ? { openSession: xSessions({ pool, keyring, workerId, clientId: config.xClientId, clientSecret: config.xClientSecret }) } : {}),
};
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
