import { Module } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { productionCollectorRegistry, productionReportRuntime } from "@ca/domain";
import { COLLECTOR_REGISTRY } from "./collector-registry.js";
import { ApiDatabase } from "./database.service.js";
import { AccountController } from "./account.controller.js";
import { AnalyticsController } from "./analytics.controller.js";
import { AuthController } from "./auth.controller.js";
import { HealthController } from "./health.controller.js";
import { ImportController } from "./import.controller.js";
import { REPORT_RUNTIME } from "./report-runtime.js";
import { WorkspaceController } from "./workspace.controller.js";

export const CONTROLLERS = [HealthController, AuthController, WorkspaceController, AccountController, ImportController, AnalyticsController];

@Module({
  // Production wiring can only resolve the live X collector, which refuses until the real X gate passes.
  // Reports are off unless the operator set both AI switches. The API only accepts requests; the worker sends them.
  providers: [ApiDatabase, { provide: COLLECTOR_REGISTRY, useFactory: productionCollectorRegistry }, { provide: REPORT_RUNTIME, useFactory: () => productionReportRuntime(loadOperatorConfig()) }],
  controllers: CONTROLLERS,
})
export class AppModule {}
