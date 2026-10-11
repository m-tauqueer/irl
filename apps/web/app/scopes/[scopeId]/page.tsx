import { apiFetch, type ScopeDetail } from "../../../lib/api";

export default async function ScopePage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!response.ok) return <main><h1>Scope unavailable</h1><p>Your session or membership does not allow access to this scope.</p><a href="/scopes">Choose a scope</a></main>;
  const scope = await response.json() as ScopeDetail;
  return <main><h1>{scope.name}</h1><p>Your role: {scope.role}</p>
    <a href={`/scopes/${scope.scopeId}/accounts`}>Accounts</a>
    {scope.kind === "WORKSPACE" && <a href={`/workspaces/${scope.scopeId}`}>Members and settings</a>}
  </main>;
}
