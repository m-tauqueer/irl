import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { loadOperatorConfig } from "@ca/config";
import { API_PREFIX } from "@ca/contracts";
import { createOperationId, writeLog } from "@ca/observability";
import { HttpContractFilter } from "./http-contract.js";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  loadOperatorConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Room for one bounded import (256 KiB of CSV, JSON-encoded); imports enforce their own byte limit.
  app.useBodyParser("json", { limit: "640kb" });
  app.setGlobalPrefix(API_PREFIX.slice(1));
  app.useGlobalFilters(new HttpContractFilter());
  // Nest's Express adapter installs JSON and urlencoded parsers. Reading the
  // body stream a second time can hang forms after it has already ended.
  app.use((req: { method?: string; route?: { path?: string } }, res: { setHeader: (name: string, value: string) => void; statusCode: number; on: (event: string, listener: () => void) => void }, next: () => void) => {
    const operationId = createOperationId();
    const started = Date.now();
    res.setHeader("x-operation-id", operationId);
    res.on("finish", () => {
      // Route templates retain useful endpoint names without recording invite
      // tokens, resource identifiers, OAuth queries or attacker-supplied paths.
      const path = req.route?.path ?? "unmatched";
      writeLog({
        service: "api",
        operationId,
        outcome: String(res.statusCode),
        message: `${req.method ?? "GET"} ${path}`,
        durationMs: Date.now() - started,
      });
    });
    next();
  });
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
}

void bootstrap();
