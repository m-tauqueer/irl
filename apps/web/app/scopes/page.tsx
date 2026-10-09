import { apiFetch, type ScopeSummary } from "../../lib/api";
import { ActionForm } from "../action-form";

export default async function ScopesPage() {
  const response = await apiFetch("/scopes");
  if (!response.ok) return <main><h1>Scopes</h1><p>Sign in to see your scopes.</p><a href="/login">Sign in</a></main>;
  const scopes = await response.json() as ScopeSummary[];
  return <main><h1>Scopes</h1><ul>{scopes.map((scope) => <li key={scope.scopeId}><a href={`/scopes/${scope.scopeId}`}>{scope.name}</a> ({scope.role})</li>)}</ul>
    <h2>Create a workspace</h2><ActionForm endpoint="/api/v1/workspaces" label="Create workspace"><label>Name<input name="name" required maxLength={120} /></label></ActionForm>
  </main>;
}
