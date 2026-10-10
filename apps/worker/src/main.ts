import { loadOperatorConfig } from "@ca/config";
import { PRODUCT_NAME } from "@ca/contracts";
import { startCommandWorker } from "@ca/queue";

const config = loadOperatorConfig();
const worker = await startCommandWorker(config.databaseUrl, { allowedHostedDomains: config.googleAllowedHostedDomains });

process.stdout.write(`${PRODUCT_NAME} worker ready\n`);

async function shutdown(): Promise<void> {
  await worker.shutdown();
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
