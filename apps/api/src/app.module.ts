import { Module } from "@nestjs/common";
import { productionCollectorRegistry } from "@ca/domain";
import { COLLECTOR_REGISTRY } from "./collector-registry.js";
import { ApiDatabase } from "./database.service.js";
import { AccountController } from "./account.controller.js";
import { AnalyticsController } from "./analytics.controller.js";
import { AuthController } from "./auth.controller.js";
import { HealthController } from "./health.controller.js";
import { ImportController } from "./import.controller.js";
import { WorkspaceController } from "./workspace.controller.js";

export const CONTROLLERS = [HealthController, AuthController, WorkspaceController, AccountController, ImportController, AnalyticsController];

@Module({
  // Production wiring can only resolve the live X collector, which refuses until the real X gate passes.
  providers: [ApiDatabase, { provide: COLLECTOR_REGISTRY, useFactory: productionCollectorRegistry }],
  controllers: CONTROLLERS,
})
export class AppModule {}
