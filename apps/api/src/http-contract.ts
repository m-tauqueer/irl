import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from "@nestjs/common";
import { apiErrorBody, ContractError, parseScopeId, SchemaError } from "@ca/contracts";
import { isDatabaseUnavailable } from "@ca/database";
import { assertSameOrigin, NotFoundError, readSession, SESSION_COOKIE } from "@ca/identity";
import { loadOperatorConfig } from "@ca/config";
import { classifyOperationalError, type ErrorClass } from "@ca/observability";
import type pg from "pg";

export interface ApiRequest { headers: { cookie?: string }; header(name: string): string | undefined; body?: Record<string, unknown> }
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}
export function uuid(value: unknown): string {
  try { return parseScopeId(typeof value === "string" ? value : undefined); }
  catch { throw new ContractError("VALIDATION_ERROR"); }
}
export function textField(value: unknown, max = 254): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new ContractError("VALIDATION_ERROR");
  return value.trim();
}
export function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return textField(value, max);
}
export async function authenticatedSession(pool: pg.Pool, request: ApiRequest, mutate = false): Promise<{ userId: string; sessionId: string }> {
  const config = loadOperatorConfig();
  if (mutate) {
    try { assertSameOrigin(request.header("origin"), config.appBaseUrl); }
    catch { throw new ContractError("FORBIDDEN_SCOPE"); }
  }
  const token = readCookie(request.headers.cookie, SESSION_COOKIE);
  if (!token) throw new ContractError("UNAUTHENTICATED");
  const client = await pool.connect();
  try {
    const session = await readSession(client, token, new Date(), config.googleAllowedHostedDomains);
    if (!session) throw new ContractError("UNAUTHENTICATED");
    return { userId: session.userId, sessionId: session.id };
  } finally { client.release(); }
}
export async function authenticatedUser(pool: pg.Pool, request: ApiRequest, mutate = false): Promise<string> {
  return (await authenticatedSession(pool, request, mutate)).userId;
}
export const CONTRACT_STATUS = {
  UNAUTHENTICATED: 401, FORBIDDEN_SCOPE: 403, INSUFFICIENT_ROLE: 403,
  INVITE_INVALID: 404, NOT_FOUND: 404, VALIDATION_ERROR: 400,
  CONFLICT: 409, ACCOUNT_OWNERSHIP_CONFLICT: 409, BUDGET_EXHAUSTED: 429, COOLDOWN_ACTIVE: 429, PROVIDER_RATE_LIMITED: 429, AI_BUSY: 429,
  AI_POLICY_BLOCKED: 409, OUTBOUND_PAUSED: 409, AI_NO_EVIDENCE: 409,
  REAUTH_REQUIRED: 409, IMPORT_INVALID: 422,
  CAPABILITY_UNAVAILABLE: 409, SERVICE_UNAVAILABLE: 503,
} as const;
@Catch()
export class HttpContractFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void }; locals?: { errorClass?: ErrorClass } }>();
    if (response.locals && !(error instanceof ContractError || error instanceof SchemaError || error instanceof NotFoundError || error instanceof HttpException)) response.locals.errorClass = classifyOperationalError(error);
    if (error instanceof ContractError) {
      response.status(CONTRACT_STATUS[error.code as keyof typeof CONTRACT_STATUS] ?? 400).json({ ...error.details, ...apiErrorBody(error.code) });
    } else if (error instanceof SchemaError) {
      response.status(400).json(apiErrorBody("VALIDATION_ERROR"));
    } else if (error instanceof NotFoundError) {
      response.status(404).json(apiErrorBody("NOT_FOUND"));
    } else if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status === 503) {
        // Readiness says which part is missing: true or false per part, nothing else.
        const parts = error.getResponse();
        response.status(503).json({ ...apiErrorBody("SERVICE_UNAVAILABLE"), ...(typeof parts === "object" ? parts : {}) });
        return;
      }
      response.status(status).json(apiErrorBody(status === 401 ? "UNAUTHENTICATED" : status === 403 ? "FORBIDDEN_SCOPE" : status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR"));
    } else if (isDatabaseUnavailable(error)) {
      response.status(503).json(apiErrorBody("SERVICE_UNAVAILABLE"));
    } else {
      // Never expose SQL, token exchange responses or configuration values.
      response.status(500).json(apiErrorBody("INTERNAL_ERROR"));
    }
  }
}
