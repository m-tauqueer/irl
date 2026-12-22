import pg from "pg";

/**
 * A pool whose lost connections are reported instead of ending the process. node-postgres emits `error` both on an
 * idle pool member and on a checked-out client; without a listener either one is an uncaught exception, so a
 * database restart would stop the API and the worker. The failed statement still rejects for its caller.
 */
export function openPool(config: pg.PoolConfig, onLost: (error: Error) => void): pg.Pool {
  const pool = new pg.Pool(config);
  pool.on("error", onLost);
  pool.on("connect", (client) => { client.on("error", onLost); });
  return pool;
}

const UNAVAILABLE = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "57P01", "57P02", "57P03", "53300"]);

/** True when the database could not be reached or closed the connection, as opposed to refusing a statement. */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && (UNAVAILABLE.has(code) || code.startsWith("08"))) return true;
  return /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error)/.test(error.message);
}
