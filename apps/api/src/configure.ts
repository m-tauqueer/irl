import type { NestExpressApplication } from "@nestjs/platform-express";
import { API_PREFIX } from "@ca/contracts";
import { HttpContractFilter } from "./http-contract.js";

/** Body limit, prefix and error contract, shared by the service and the fixture server. */
export function configureApp(app: NestExpressApplication): void {
  // Room for one bounded import (256 KiB of CSV, JSON-encoded); imports enforce their own byte limit.
  app.useBodyParser("json", { limit: "640kb" });
  app.setGlobalPrefix(API_PREFIX.slice(1));
  app.useGlobalFilters(new HttpContractFilter());
}
