import { apiFetch, type ScopeDetail } from "../../../../lib/api";

export default async function SettingsPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!response.ok) return <main><h1>Settings unavailable</h1></main>;
  const scope = await response.json() as ScopeDetail;
  return <main><h1>Settings</h1><p>Your role: {scope.role}</p>{scope.kind === "WORKSPACE" ? <a href={`/workspaces/${scopeId}`}>Members and ownership</a> : <p>Personal settings stay in this scope. They are not shared with a workspace.</p>}</main>;
}