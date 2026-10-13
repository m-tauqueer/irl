import { apiFetch, type ScopeDetail } from "../../../../lib/api";
import { ActionForm } from "../../../action-form";

interface AccountHealth {
  accountId: string;
  platform: string;
  displayHandle: string | null;
  displayName: string | null;
  identityStatus: string;
  connectionStatus: string;
  collectionMode: "manual" | "automatic";
  credentialHealth: string;
  capabilityVersion: string | null;
  allowedActions: string[];
  lastCollectedAt: string | null;
}

export default async function AccountsPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const scopeResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!scopeResponse.ok) return <main><h1>Accounts unavailable</h1><a href="/scopes">Choose a scope</a></main>;
  const scope = await scopeResponse.json() as ScopeDetail;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  const accounts = accountsResponse.ok ? await accountsResponse.json() as AccountHealth[] : [];
  const canManage = scope.role === "OWNER" || scope.role === "ADMIN" || scope.role === "PERSONAL_OWNER";
  return <main>
    <h1>{scope.name} accounts</h1>
    <ul>{accounts.map((account) => <li key={account.accountId}>
      {account.displayHandle ?? account.displayName ?? account.platform} ({account.collectionMode}, {account.connectionStatus}, credential {account.credentialHealth})
      {canManage && account.identityStatus === "VERIFIED" && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts/${account.accountId}/disconnect`} label="Disconnect" />}
      {canManage && account.collectionMode === "manual" && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts/${account.accountId}/posts`} label="Add post"><label>Local key<input name="dedupKey" required /></label><label>Published at<input name="publishedAt" required placeholder="2026-10-07T09:00:00.000Z" /></label></ActionForm>}
    </li>)}</ul>
    {canManage && <div id="add-account"><ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts`} label="Add manual account">
      <label>Platform<input name="platform" required defaultValue="x" /></label>
      <label>Handle<input name="displayHandle" required /></label>
    </ActionForm></div>}
  </main>;
}
