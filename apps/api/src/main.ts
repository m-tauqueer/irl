import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { loadOperatorConfig } from "@ca/config";
import { API_PREFIX } from "@ca/contracts";
import { createOperationId, writeLog } from "@ca/observability";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  loadOperatorConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix(API_PREFIX.slice(1));
  app.use((req: { method?: string; path?: string; header: (name: string) => string | undefined }, res: { setHeader: (name: string, value: string) => void; statusCode: number; on: (event: string, listener: () => void) => void }, next: () => void) => {
    const operationId = req.header("x-operation-id") ?? createOperationId();
    const started = Date.now();
    res.setHeader("x-operation-id", operationId);
    res.on("finish", () => {
      const path = (req.path ?? "").split("?")[0] ?? "";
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
