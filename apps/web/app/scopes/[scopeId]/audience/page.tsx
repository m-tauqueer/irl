import { apiFetch } from "../../../../lib/api";

interface AccountHealth { accountId: string; displayHandle: string | null }
interface Audience { status: string; reason: string | null; net: string | null; elapsedHours: number | null; velocityPerHour: number | null; growthPercent: number | null; start: { observedAt: string; value: string } | null; end: { observedAt: string; value: string } | null; conversion: null; coverage: { observations: number; exactInstants: number }; observations: { items: Array<{ snapshotId: string; observedAt: string; value: string | null; availability: string; display: string | null }>; nextCursor: string | null } }

export default async function AudiencePage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ accountId?: string; cursor?: string }> }) {
  const { scopeId } = await params;
  const { accountId, cursor } = await searchParams;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  if (!accountsResponse.ok) return <main><h1>Audience unavailable</h1></main>;
  const accounts = await accountsResponse.json() as AccountHealth[];
  const selected = accounts.find((account) => account.accountId === accountId) ?? accounts[0];
  const audienceResponse = selected ? await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/audience?accountId=${encodeURIComponent(selected.accountId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`) : undefined;
  const audience = audienceResponse?.ok ? await audienceResponse.json() as Audience : undefined;
  return <main className="stack">
    <h1>Audience</h1>
    <p className="muted">Follower change uses stored snapshots. Missing counts stay missing. No post is treated as the cause.</p>
    {accounts.length === 0 ? <p>No accounts yet.</p> : <ul>{accounts.map((account) => <li key={account.accountId}><a href={`/scopes/${scopeId}/audience?accountId=${account.accountId}`} aria-current={account.accountId === selected?.accountId ? "page" : undefined}>{account.displayHandle ?? account.accountId}</a></li>)}</ul>}
    {selected && <section className="card">
      <h2>{selected.displayHandle ?? "Account"}</h2>
      <p>Follower observations in the last 7 days: {audience ? `${audience.coverage.observations} stored, ${audience.coverage.exactInstants} exact` : "unavailable"}</p>
      <p>Follower change: {audience?.status === "AVAILABLE" ? `${audience.net} (${audience.start?.value} at ${audience.start?.observedAt} → ${audience.end?.value} at ${audience.end?.observedAt}; ${audience.velocityPerHour}/h${audience.growthPercent === null ? "" : `, ${audience.growthPercent}%`})` : `unavailable${audience?.reason ? ` (${audience.reason.toLowerCase().replaceAll("_", " ")})` : ""}`}</p>
      {audience && audience.observations.items.length > 0 && <ul>{audience.observations.items.map((item) => <li key={item.snapshotId}>{item.observedAt}: {item.value ?? item.display ?? `missing (${item.availability.toLowerCase().replaceAll("_", " ")})`}</li>)}</ul>}
      {selected && audience?.observations.nextCursor && <p><a href={`/scopes/${scopeId}/audience?accountId=${encodeURIComponent(selected.accountId)}&cursor=${encodeURIComponent(audience.observations.nextCursor)}`}>Next observations</a></p>}
      <p>Conversion from a post: {audience?.conversion === null ? "not calculated" : "not calculated"}</p>
    </section>}
  </main>;
}
