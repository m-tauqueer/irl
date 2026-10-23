import { hostname } from "node:os";
import pg from "pg";
import { loadOperatorConfig } from "@ca/config";
import { PRODUCT_NAME } from "@ca/contracts";
import { productionCollectorRegistry } from "@ca/domain";
import { collectionHandlers, startCollectionScheduler, startCommandWorker, startQueueSender } from "@ca/queue";

const config = loadOperatorConfig();
// Production wiring resolves only reviewed live collectors. The live X collector refuses every call until the
// real X gate passes, so scheduled collection plans nothing and handlers fail closed; no fixture is reachable.
const registry = productionCollectorRegistry();
const workerId = `worker:${hostname().slice(0, 64)}:${process.pid}`;
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 6 });
const collection = { pool, registry, paidCollectionEnabled: config.paidCollectionEnabled, workerId };
const worker = await startCommandWorker(config.databaseUrl, {
  allowedHostedDomains: config.googleAllowedHostedDomains,
  handlers: collectionHandlers(collection),
});
const sender = await startQueueSender(config.databaseUrl);
const scheduler = startCollectionScheduler({ ...collection, boss: sender.boss, intervalMs: 60_000 });

process.stdout.write(`${PRODUCT_NAME} worker ready\n`);

async function shutdown(): Promise<void> {
  await scheduler.stop();
  await worker.shutdown();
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
