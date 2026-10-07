import pg from "pg";
import { BASELINE_MIGRATION } from "./constants.js";

export async function databaseReady(databaseUrl: string): Promise<boolean> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 1000,
  });
  try {
    const result = await pool.query(
      `SELECT 1 FROM "_prisma_migrations"
       WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      [BASELINE_MIGRATION],
    );
    return (result.rowCount ?? 0) === 1;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}
