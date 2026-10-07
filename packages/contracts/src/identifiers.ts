import { ContractError, SchemaError } from "./errors.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseScopeId(scopeId: string | undefined): string {
  if (scopeId === undefined || !UUID_PATTERN.test(scopeId)) {
    throw new ContractError("FORBIDDEN_SCOPE");
  }
  return scopeId.toLowerCase();
}

export function parseExternalId(value: string | undefined): string {
  if (value === undefined || value.trim() === "" || value !== value.trim()) {
    throw new SchemaError();
  }
  return value;
}
