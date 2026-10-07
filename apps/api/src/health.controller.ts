import { Controller, Get } from "@nestjs/common";
import { API_PREFIX } from "@ca/contracts";

@Controller("health")
export class HealthController {
  @Get()
  health(): { status: "ok"; service: "api"; prefix: typeof API_PREFIX } {
    return { status: "ok", service: "api", prefix: API_PREFIX };
  }
}
