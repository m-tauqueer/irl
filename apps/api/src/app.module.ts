import { Module } from "@nestjs/common";
import { ApiDatabase } from "./database.service.js";
import { AuthController } from "./auth.controller.js";
import { HealthController } from "./health.controller.js";
import { WorkspaceController } from "./workspace.controller.js";

@Module({
  providers: [ApiDatabase],
  controllers: [HealthController, AuthController, WorkspaceController],
})
export class AppModule {}
