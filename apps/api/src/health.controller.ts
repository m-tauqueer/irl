import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import { API_PREFIX } from "@ca/contracts";
import { databaseReady } from "@ca/database";

@Controller()
export class HealthController {
  @Get("health")
  health(): { status: "ok"; service: "api"; prefix: typeof API_PREFIX } {
    return { status: "ok", service: "api", prefix: API_PREFIX };
  }

  @Get("ready")
  async ready(): Promise<{ status: "ready" }> {
    const config = loadOperatorConfig();
    if (!(await databaseReady(config.databaseUrl))) {
      throw new ServiceUnavailableException({ status: "not_ready" });
    }
    return { status: "ready" };
  }
}
