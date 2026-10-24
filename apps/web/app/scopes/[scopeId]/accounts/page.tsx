import { apiFetch, type ScopeDetail } from "../../../../lib/api";
import { ActionForm } from "../../../action-form";
import { ImportPanel } from "./import-panel";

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

export default async function AccountsPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ x?: string }> }) {
  const { scopeId } = await params;
  const { x } = await searchParams;
  const scopeResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!scopeResponse.ok) return <main><h1>Accounts unavailable</h1><a href="/scopes">Choose a scope</a></main>;
  const scope = await scopeResponse.json() as ScopeDetail;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  const accounts = accountsResponse.ok ? await accountsResponse.json() as AccountHealth[] : [];
  const canManage = scope.role === "OWNER" || scope.role === "ADMIN" || scope.role === "PERSONAL_OWNER";
  return <main className="stack">
    <h1>{scope.name} accounts</h1>
    <p className="muted">Connect X on one account. The login is saved on that row. Profile and posts are not read until the credits check is confirmed.</p>
    {x === "pending" && <p>X login saved. This row is still not a verified profile, and no posts were downloaded.</p>}
    <ul>{accounts.map((account) => <li key={account.accountId}>
      {account.displayHandle ?? account.displayName ?? account.platform}
      {account.identityStatus === "UNVERIFIED" && account.credentialHealth === "NONE" && " — not connected"}
      {account.identityStatus === "UNVERIFIED" && account.credentialHealth === "USABLE" && " — X login saved, profile not read"}
      {account.identityStatus === "VERIFIED" && ` — connected (${account.connectionStatus})`}
      {canManage && account.platform === "x" && account.identityStatus === "UNVERIFIED" && account.credentialHealth === "NONE" && <p><a className="add-account" href={`/api/v1/scopes/${scopeId}/oauth/x/start?accountId=${account.accountId}`}>Connect X</a></p>}
      {canManage && (account.identityStatus === "VERIFIED" || account.credentialHealth === "USABLE") && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts/${account.accountId}/disconnect`} label="Disconnect" />}
      {canManage && account.collectionMode === "manual" && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts/${account.accountId}/posts`} label="Add post"><label>Local key<input name="dedupKey" required /></label><label>Published at<input name="publishedAt" required placeholder="2026-10-07T09:00:00.000Z" /></label></ActionForm>}
    </li>)}</ul>
    {canManage && accounts.length > 0 && <ImportPanel scopeId={scopeId} accounts={accounts.map((account) => ({ accountId: account.accountId, label: account.displayHandle ?? account.displayName ?? account.platform }))} />}
    {canManage && <section className="card" id="add-account"><h2>Add by hand</h2><p className="muted">Use this only when X is not connected. It does not download posts.</p><ActionForm endpoint={`/api/v1/scopes/${scopeId}/accounts`} label="Add manual account">
      <label>Platform<input name="platform" required defaultValue="x" /></label>
      <label>Handle<input name="displayHandle" required /></label>
    </ActionForm></section>}
  </main>;
}
