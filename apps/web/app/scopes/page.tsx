import { load, type ScopeSummary } from "../../lib/api";
import { ROLE_LABEL, scopeName } from "../../lib/format";
import { ActionForm } from "../action-form";
import { Card, PageHead } from "../ui";
import { Unavailable } from "../unavailable";

export const metadata = { title: "Workspaces" };
export default async function ScopesPage() {
  const scopes = await load<ScopeSummary[]>("/scopes");
  if (!scopes.ok) return <Unavailable code={scopes.code} title="Workspaces" />;
  return <div className="stack">
    <PageHead title="Workspaces">Each workspace keeps its accounts, posts and reports to itself. Personal is private to you; the others are shared with their members.</PageHead>
    <div className="grid-2">
      <Card title="Your workspaces"><ul className="link-list">{scopes.data.map((scope) => <li key={scope.scopeId}><a href={`/scopes/${scope.scopeId}/overview`}><strong>{scopeName(scope, scopes.data)}</strong><span className="muted small">{scope.kind === "PERSONAL" ? "Private to you" : ROLE_LABEL[scope.role]}</span></a></li>)}</ul></Card>
      <Card title="Create a workspace"><p className="muted">You become its owner. It starts empty, and nothing moves out of Personal.</p>
        <ActionForm endpoint="/api/v1/workspaces" label="Create workspace"><label className="field">Name<input className="input" name="name" required maxLength={120} autoComplete="off" /></label></ActionForm></Card>
    </div>
  </div>;
}
