import { parseScopeId, SchemaError } from "@ca/contracts";

export const COMMAND_QUEUE = "irl.commands";
/** Model calls can take two minutes, so they wait in their own queue and never hold up collection. */
export const REPORT_QUEUE = "irl.reports";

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

export const queueOf = (kind: JobKind): string => kind === "GENERATE_ANALYSIS" ? REPORT_QUEUE : COMMAND_QUEUE;

export interface JobCommand {
  operationId: string;
  scopeId: string;
  kind: JobKind;
  accountId?: string;
  runId?: string;
  generation?: number;
  actorUserId?: string;
}

const COMMAND_FIELDS = new Set(["operationId", "scopeId", "kind", "accountId", "runId", "generation", "actorUserId"]);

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
  if (typeof input !== "object" || input === null) {
    throw new SchemaError();
  }
  const record = input as Record<string, unknown>;
  if (Object.keys(record).some((key) => !COMMAND_FIELDS.has(key))) throw new SchemaError();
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
    if (typeof record.generation !== "number" || !Number.isSafeInteger(record.generation) || record.generation < 1 || record.generation > 2147483647) {
      throw new SchemaError();
    }
    command.generation = record.generation;
  }
  if (record.actorUserId !== undefined) {
    command.actorUserId = parseScopeId(typeof record.actorUserId === "string" ? record.actorUserId : undefined);
  }
  return command;
}
