import { cookies } from "next/headers";

export interface ScopeSummary { scopeId: string; kind: "PERSONAL" | "WORKSPACE"; name: string; role: "PERSONAL_OWNER" | "OWNER" | "ADMIN" | "MEMBER" }
export interface ScopeDetail extends ScopeSummary { userId: string }
// This address is server-only. Browser navigation always uses relative URLs.
export function internalApiBase(): string {
  return process.env.API_INTERNAL_URL ?? process.env.API_BASE_URL ?? "http://127.0.0.1:3001";
}
export async function apiFetch(path: string, authenticated = true): Promise<Response> {
  const session = (await cookies()).get("irl_session")?.value;
  if (authenticated && !session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  return fetch(`${internalApiBase()}/api/v1${path}`, {
    headers: session ? { cookie: `irl_session=${session}` } : {}, cache: "no-store", signal: AbortSignal.timeout(5000),
  });
}
