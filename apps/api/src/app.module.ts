import { Module } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { productionCollectorRegistry, productionReportRuntime, productionXIdentity } from "@ca/domain";
import { COLLECTOR_REGISTRY, X_IDENTITY } from "./collector-registry.js";
import { ApiDatabase } from "./database.service.js";
import { AccountController } from "./account.controller.js";
import { AnalyticsController } from "./analytics.controller.js";
import { AuthController } from "./auth.controller.js";
import { EntryController } from "./entry.controller.js";
import { ExportFileController } from "./export-file.controller.js";
import { HealthController } from "./health.controller.js";
import { ImportController } from "./import.controller.js";
import { REPORT_RUNTIME } from "./report-runtime.js";
import { WorkspaceController } from "./workspace.controller.js";

export const CONTROLLERS = [HealthController, AuthController, WorkspaceController, AccountController, EntryController, ImportController, ExportFileController, AnalyticsController];

@Module({
  // Without X_LIVE_READS=true the X collector refuses every call and no login is checked (decision 0023). With it, the
  // API makes one kind of call itself, the login check; the worker collects.
  // Reports are off unless the operator set both AI switches. The API only accepts requests; the worker sends them.
  providers: [ApiDatabase, { provide: COLLECTOR_REGISTRY, useFactory: () => productionCollectorRegistry(loadOperatorConfig()) }, { provide: X_IDENTITY, useFactory: () => productionXIdentity(loadOperatorConfig()) }, { provide: REPORT_RUNTIME, useFactory: () => productionReportRuntime(loadOperatorConfig()) }],
  controllers: CONTROLLERS,
})
export class AppModule {}
