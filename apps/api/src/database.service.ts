import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { loadOperatorConfig } from "@ca/config";
import type pg from "pg";
import { openPool } from "@ca/database";
import { connectionLossLogger } from "@ca/observability";
import { startQueueSender, type QueueSender } from "@ca/queue";

const INSTALLATION_ID = "00000000-0000-4000-8000-000000000001";

@Injectable()
export class ApiDatabase implements OnModuleInit, OnModuleDestroy {
  private pool?: pg.Pool;
  private sender?: Promise<QueueSender>;
  /** A long-lived queue producer, started on first use so read-only routes never open one. */
  getQueue(): Promise<QueueSender> {
    this.sender ??= startQueueSender(loadOperatorConfig().databaseUrl).catch((error: unknown) => {
      this.sender = undefined;
      throw error;
    });
    return this.sender;
  }
  getPool(): pg.Pool {
    this.pool ??= openPool({ connectionString: loadOperatorConfig().databaseUrl, max: 8, connectionTimeoutMillis: 2000 }, connectionLossLogger("api"));
    return this.pool;
  }
  async onModuleInit(): Promise<void> {
    const config = loadOperatorConfig();
    await this.getPool().query(
      `INSERT INTO installation_config (id, deployment_cutoff_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [INSTALLATION_ID, config.installationDeployedAt],
    );
  }
  async onModuleDestroy(): Promise<void> {
    if (this.sender) await (await this.sender.catch(() => undefined))?.stop();
    await this.pool?.end();
  }
}
