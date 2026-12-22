import pg from "pg";
import { REQUIRED_MIGRATIONS } from "./constants.js";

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
  pool.on("error", () => undefined);
  try {
    await pool.query("SELECT 1");
    const migration = await pool.query(
      `SELECT 1 FROM "_prisma_migrations"
       WHERE migration_name = ANY($1::text[]) AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      [[...REQUIRED_MIGRATIONS]],
    );
    const queue = await pool.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss'");
    return {
      database: true,
      migration: (migration.rowCount ?? 0) === REQUIRED_MIGRATIONS.length,
      queue: (queue.rowCount ?? 0) === 1,
    };
  } catch (error) {
    // The server answered but was never migrated: the migration table does not exist.
    if ((error as { code?: string }).code === "42P01") return { database: true, migration: false, queue: false };
    return { database: false, migration: false, queue: false };
  } finally {
    await pool.end();
  }
}

export async function databaseReady(databaseUrl: string): Promise<boolean> {
  const report = await dependencyReport(databaseUrl);
  return report.database && report.migration;
}
