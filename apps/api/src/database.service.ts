import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import pg from "pg";

@Injectable()
export class ApiDatabase implements OnModuleDestroy {
  private pool?: pg.Pool;
  getPool(): pg.Pool {
    this.pool ??= new pg.Pool({ connectionString: loadOperatorConfig().databaseUrl, max: 8, connectionTimeoutMillis: 2000 });
    return this.pool;
  }
  async onModuleDestroy(): Promise<void> { await this.pool?.end(); }
}
