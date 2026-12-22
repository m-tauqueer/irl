import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { loadOperatorConfig } from "@ca/config";
import { createOperationId, writeLog, type ErrorClass } from "@ca/observability";
import { configureApp } from "./configure.js";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  loadOperatorConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  // Nest's Express adapter installs JSON and urlencoded parsers. Reading the
  // body stream a second time can hang forms after it has already ended.
  app.use((req: { method?: string; route?: { path?: string } }, res: { setHeader: (name: string, value: string) => void; statusCode: number; locals: { errorClass?: ErrorClass }; on: (event: string, listener: () => void) => void }, next: () => void) => {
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
        ...(res.locals.errorClass ? { errorClass: res.locals.errorClass } : {}),
        durationMs: Date.now() - started,
      });
    });
    next();
  });
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
}

void bootstrap();
