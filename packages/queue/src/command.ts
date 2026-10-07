import { parseScopeId, SchemaError } from "@ca/contracts";

export const COMMAND_QUEUE = "irl.commands";

export const JOB_KINDS = [
  "DISCOVER_POSTS",
  "COLLECT_POST_METRICS",
  "COLLECT_ACCOUNT_METRICS",
  "REFRESH_CREDENTIAL",
  "IMPORT_COMMIT",
  "GENERATE_ANALYSIS",
  "RETENTION_SWEEP",
] as const;

export type JobKind = (typeof JOB_KINDS)[number];

export interface JobCommand {
  operationId: string;
  scopeId: string;
  kind: JobKind;
  accountId?: string;
  runId?: string;
  generation?: number;
}

const SECRET_KEYS = new Set(["accessToken", "refreshToken", "token", "secret", "apiKey", "password", "authorization"]);

export class TransientJobError extends Error {
  constructor() {
    super("transient job failure");
    this.name = "TransientJobError";
  }
}

export class PermanentJobError extends Error {
  constructor() {
    super("permanent job failure");
    this.name = "PermanentJobError";
  }
}

export function parseJobCommand(input: unknown): JobCommand {
  assertNoSecrets(input);
  if (typeof input !== "object" || input === null) {
    throw new SchemaError();
  }
  const record = input as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string" || !JOB_KINDS.includes(kind as JobKind)) {
    throw new SchemaError();
  }
  const operationId = typeof record.operationId === "string" ? record.operationId : undefined;
  parseScopeId(operationId);
  const scopeId = parseScopeId(typeof record.scopeId === "string" ? record.scopeId : undefined);
  const command: JobCommand = { operationId: operationId ?? "", scopeId, kind: kind as JobKind };
  if (record.accountId !== undefined) {
    command.accountId = parseScopeId(typeof record.accountId === "string" ? record.accountId : undefined);
  }
  if (record.runId !== undefined) {
    command.runId = parseScopeId(typeof record.runId === "string" ? record.runId : undefined);
  }
  if (record.generation !== undefined) {
    if (typeof record.generation !== "number" || !Number.isInteger(record.generation) || record.generation < 1) {
      throw new SchemaError();
    }
    command.generation = record.generation;
  }
  return command;
}

function assertNoSecrets(value: unknown): void {
  if (typeof value !== "object" || value === null) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) {
      throw new SchemaError();
    }
    assertNoSecrets(child);
  }
}
