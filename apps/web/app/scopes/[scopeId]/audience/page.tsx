import { apiFetch } from "../../../../lib/api";

interface AccountHealth { accountId: string; displayHandle: string | null }
interface Audience { status: string; net: number | string | null; velocity: number | null; percent: number | null; conversion: null; points: number }

export default async function AudiencePage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ accountId?: string }> }) {
  const { scopeId } = await params;
  const { accountId } = await searchParams;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  if (!accountsResponse.ok) return <main><h1>Audience unavailable</h1></main>;
  const accounts = await accountsResponse.json() as AccountHealth[];
  const selected = accounts.find((account) => account.accountId === accountId) ?? accounts[0];
  const audienceResponse = selected ? await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/audience?accountId=${encodeURIComponent(selected.accountId)}`) : undefined;
  const audience = audienceResponse?.ok ? await audienceResponse.json() as Audience : undefined;
  return <main className="stack">
    <h1>Audience</h1>
    <p className="muted">Follower change uses stored snapshots. Missing counts stay missing. No post is treated as the cause.</p>
    {accounts.length === 0 ? <p>No accounts yet.</p> : <ul>{accounts.map((account) => <li key={account.accountId}><a href={`/scopes/${scopeId}/audience?accountId=${account.accountId}`} aria-current={account.accountId === selected?.accountId ? "page" : undefined}>{account.displayHandle ?? account.accountId}</a></li>)}</ul>}
    {selected && <section className="card">
      <h2>{selected.displayHandle ?? "Account"}</h2>
      <p>Snapshots in the last 7 days: {audience?.points ?? "unavailable"}</p>
      <p>Follower change: {audience?.status === "AVAILABLE" ? audience.net : "unavailable"}</p>
      <p>Conversion from a post: {audience?.conversion === null ? "not calculated" : "not calculated"}</p>
    </section>}
  </main>;
}
