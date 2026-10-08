import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { API_PREFIX } from "@ca/contracts";
import { dependencyReport } from "@ca/database";

@Controller()
export class HealthController {
  @Get("health")
  health(): { status: "ok"; service: "api"; prefix: typeof API_PREFIX } {
    return { status: "ok", service: "api", prefix: API_PREFIX };
  }

  @Get("ready")
  async ready(): Promise<{ status: "ready"; database: boolean; migration: boolean; queue: boolean }> {
    const config = loadOperatorConfig();
    const report = await dependencyReport(config.databaseUrl);
    if (!report.database || !report.migration) {
      throw new ServiceUnavailableException({ status: "not_ready", ...report });
    }
    return { status: "ready", ...report };
  }
}
