import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { loadOperatorConfig } from "@ca/config";
import { API_PREFIX } from "@ca/contracts";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  loadOperatorConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix(API_PREFIX.slice(1));
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
}

void bootstrap();
