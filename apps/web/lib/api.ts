import { cookies } from "next/headers";

export type Role = "PERSONAL_OWNER" | "OWNER" | "ADMIN" | "MEMBER";
export interface ScopeSummary { scopeId: string; kind: "PERSONAL" | "WORKSPACE"; name: string; role: Role }
export interface ScopeDetail extends ScopeSummary { userId: string }
// This address is server-only. Browser navigation always uses relative URLs.
export function internalApiBase(): string {
  return process.env.API_INTERNAL_URL ?? process.env.API_BASE_URL ?? "http://127.0.0.1:3001";
}
export async function apiFetch(path: string, authenticated = true): Promise<Response> {
  const session = (await cookies()).get("irl_session")?.value;
  if (authenticated && !session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  return fetch(`${internalApiBase()}/api/v1${path}`, {
    headers: session ? { cookie: `irl_session=${session}` } : {}, cache: "no-store", signal: AbortSignal.timeout(15000),
  });
}

export type Loaded<T> = { ok: true; data: T } | { ok: false; code: string };
/** A read with its failure kept, so a screen can say what went wrong instead of looking empty. Never cached. */
export async function load<T>(path: string, authenticated = true): Promise<Loaded<T>> {
  let response: Response;
  try { response = await apiFetch(path, authenticated); } catch { return { ok: false, code: "SERVICE_UNAVAILABLE" }; }
  const body = await response.json().catch(() => ({})) as { code?: string };
  return response.ok ? { ok: true, data: body as T } : { ok: false, code: body.code ?? "SERVICE_UNAVAILABLE" };
}

export const canManage = (role: Role): boolean => role !== "MEMBER";
