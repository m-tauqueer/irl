import pg from "pg";
import { BASELINE_MIGRATION } from "./constants.js";

export interface DependencyReport {
  database: boolean;
  migration: boolean;
  queue: boolean;
}

export async function dependencyReport(databaseUrl: string): Promise<DependencyReport> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 1000,
  });
  try {
    await pool.query("SELECT 1");
    const migration = await pool.query(
      `SELECT 1 FROM "_prisma_migrations"
       WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      [BASELINE_MIGRATION],
    );
    const queue = await pool.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss'");
    return {
      database: true,
      migration: (migration.rowCount ?? 0) === 1,
      queue: (queue.rowCount ?? 0) === 1,
    };
  } catch {
    return { database: false, migration: false, queue: false };
  } finally {
    await pool.end();
  }
}

export async function databaseReady(databaseUrl: string): Promise<boolean> {
  const report = await dependencyReport(databaseUrl);
  return report.database && report.migration;
}
