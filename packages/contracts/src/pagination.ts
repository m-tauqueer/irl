import { SchemaError } from "./errors.js";

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

export interface PageRequest {
  limit: number;
  cursor?: string;
}

export interface PageCursor {
  version: 1;
  id: string;
  sort: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function parsePageRequest(input: { limit?: number; cursor?: string }): PageRequest {
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new SchemaError();
  }
  if (input.cursor !== undefined) {
    decodeCursor(input.cursor);
  }
  return { limit, ...(input.cursor === undefined ? {} : { cursor: input.cursor }) };
}

export function encodeCursor(cursor: PageCursor): string {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeCursor(cursor: string): PageCursor {
  try {
    const parsed: unknown = JSON.parse(decodeBase64Url(cursor));
    if (!isPageCursor(parsed)) {
      throw new SchemaError();
    }
    return parsed;
  } catch (error) {
    if (error instanceof SchemaError) {
      throw error;
    }
    throw new SchemaError();
  }
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeBase64Url(value: string): string {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function isPageCursor(value: unknown): value is PageCursor {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.version === 1 && typeof record.id === "string" && record.id.length > 0 && typeof record.sort === "string";
}
