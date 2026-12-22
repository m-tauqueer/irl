import { internalApiBase } from "../../../../lib/api";

export const dynamic = "force-dynamic";
async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  if (path.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\"))) return new Response(null, { status: 400 });
  const source = new URL(request.url);
  const target = new URL(`/api/v1/${path.map(encodeURIComponent).join("/")}${source.search}`, internalApiBase());
  const headers = new Headers();
  for (const name of ["cookie", "content-type", "origin"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // A whole-scope export or erasure, a login check that waits for X, and a large upload can take longer than a page.
  const long = path[0] === "scopes" && (path[2] === "export" || path[2] === "erasure" || path[4] === "verify" || path.includes("export-files"));
  try {
    const upstream = await fetch(target, {
      method: request.method, headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(long ? 10 * 60_000 : 15000),
      ...(request.method === "POST" ? { body: request.body, duplex: "half" } : {}),
    } as RequestInit);
    const outgoing = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
    for (const name of ["content-type", "content-disposition", "location", "x-operation-id"]) {
      const value = upstream.headers.get(name);
      if (value) outgoing.set(name, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) outgoing.append("set-cookie", cookie);
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return Response.json({ code: "SERVICE_UNAVAILABLE", message: "The service is unavailable. Try again." }, { status: 503 });
  }
}
export const GET = proxy;
export const POST = proxy;
