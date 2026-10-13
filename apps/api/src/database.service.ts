import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import pg from "pg";

const INSTALLATION_ID = "00000000-0000-4000-8000-000000000001";

@Injectable()
export class ApiDatabase implements OnModuleInit, OnModuleDestroy {
  private pool?: pg.Pool;
  getPool(): pg.Pool {
    this.pool ??= new pg.Pool({ connectionString: loadOperatorConfig().databaseUrl, max: 8, connectionTimeoutMillis: 2000 });
    return this.pool;
  }
  async onModuleInit(): Promise<void> {
    const config = loadOperatorConfig();
    await this.getPool().query(
      `INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [INSTALLATION_ID, config.installationDeployedAt],
    );
  }
  async onModuleDestroy(): Promise<void> { await this.pool?.end(); }
}
