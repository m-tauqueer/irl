import { randomUUID } from "node:crypto";

export type ErrorClass = "TIMEOUT" | "TRANSIENT" | "STARTUP" | "PERMANENT";

export interface LogEvent {
  service: "api" | "worker";
  operationId: string;
  scopeId?: string;
  jobId?: string;
  outcome: string;
  errorClass?: ErrorClass;
  message: string;
  durationMs?: number;
}

const SECRET_ASSIGNMENT = /(?:secret|token|password|authorization|ciphertext|api[-_]?key)\s*=\s*\S+/i;

export function createOperationId(): string {
  return randomUUID();
}

export function classifyOperationalError(error: unknown): ErrorClass {
  const text = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : error;
  const message = String(text);
  if (/timeout|timed out|etimedout/i.test(message)) {
    return "TIMEOUT";
  }
  if (/econnrefused|startup|cannot find module|config/i.test(message)) {
    return "STARTUP";
  }
  if (/econnreset|503|429|temporary|connection terminated|terminating connection|connection error|database system is (?:starting up|shutting down|in recovery)|not yet accepting connections/i.test(message)) {
    return "TRANSIENT";
  }
  return "PERMANENT";
}

const lastReport = new Map<string, number>();
/**
 * Reports background database failures, at most one line per kind every ten seconds in a process: an outage closes
 * many connections at once. A failure that is not a lost connection keeps its own name.
 */
export function connectionLossLogger(service: LogEvent["service"]): (error: unknown) => void {
  return (error) => {
    const errorClass = classifyOperationalError(error);
    const outcome = errorClass === "PERMANENT" ? "database_error" : "connection_lost";
    if (Date.now() - (lastReport.get(outcome) ?? Number.NEGATIVE_INFINITY) < 10_000) return;
    lastReport.set(outcome, Date.now());
    writeLog({ service, operationId: "database", outcome, errorClass, message: error instanceof Error ? error.name : "Error" });
  };
}

export function formatLog(event: LogEvent): string {
  const sanitized: Record<string, string | number> = {
    service: event.service,
    operationId: sanitizeText(event.operationId),
    outcome: sanitizeText(event.outcome),
    message: sanitizeText(event.message),
  };
  if (event.scopeId) {
    sanitized.scopeId = sanitizeText(event.scopeId);
  }
  if (event.jobId) {
    sanitized.jobId = sanitizeText(event.jobId);
  }
  if (event.errorClass) {
    sanitized.errorClass = event.errorClass;
  }
  if (event.durationMs !== undefined) {
    sanitized.durationMs = event.durationMs;
  }
  return JSON.stringify(sanitized);
}

export function writeLog(event: LogEvent): void {
  process.stdout.write(`${formatLog(event)}\n`);
}

function sanitizeText(value: string): string {
  return value
    .replace(SECRET_ASSIGNMENT, "[redacted]")
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-url]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
}
