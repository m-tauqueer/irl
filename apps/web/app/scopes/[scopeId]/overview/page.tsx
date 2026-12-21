import { apiFetch, type ScopeDetail } from "../../../../lib/api";
import { Unavailable } from "../../../unavailable";

interface Range { min: string | null; max: string | null }
interface LifetimeMetric { metric: string; status: string; total: string | null; postsWithValue: number; postsMissing: number; missingReasons: Record<string, number> ; observedRange: Range }
interface WindowMetric { metric: string; status: string; netChange: string | null; postsWithChange: number; postsDecreased: number; excluded: Record<string, number>; startObservedRange: Range; endObservedRange: Range }
interface WeightedRate { status: string; numerator: string | null; denominatorValue: string | null; percent: number | null; postsIncluded: number; postsExcluded: number; excluded: Record<string, number> }
interface FollowerChange { accountId: string; displayHandle: string | null; status: string; reason: string | null; net: string | null; elapsedHours: number | null; start: { observedAt: string; value: string } | null; end: { observedAt: string; value: string } | null }
interface Overview {
  window: { from: string; to: string };
  knowledgeCutoffAt: string;
  lifetime: Array<{ platform: string; posts: number; metrics: LifetimeMetric[]; weightedEngagementRate: WeightedRate }>;
  windowChange: Array<{ platform: string; posts: number; metrics: WindowMetric[] }>;
  audience: FollowerChange[];
}
interface AccountHealth { accountId: string; displayHandle: string | null; connectionStatus: string; lastCollectedAt: string | null; lastManualEntryAt: string | null }
interface ListedPost { postId: string; displayHandle: string | null; publishedAt: string | null }

function reasons(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  return entries.length === 0 ? "" : entries.map(([reason, count]) => `${reason.toLowerCase().replaceAll("_", " ")} ${count}`).join(", ");
}

export default async function OverviewPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!response.ok) return <Unavailable code={((await response.json().catch(() => ({}))) as { code?: string }).code ?? "SERVICE_UNAVAILABLE"} title="Overview" />;
  const scope = await response.json() as ScopeDetail;
  const overviewResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/overview`);
  const overview = overviewResponse.ok ? await overviewResponse.json() as Overview : undefined;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  const accounts = accountsResponse.ok ? await accountsResponse.json() as AccountHealth[] : [];
  const postsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts`);
  const posts = postsResponse.ok ? await postsResponse.json() as ListedPost[] : [];
  return <div className="stack">
    <header>
      <h1>Overview</h1>
      <p className="muted">{scope.name}. {overview ? `Window ${overview.window.from} to ${overview.window.to}; data learned by ${overview.knowledgeCutoffAt}.` : "Analytics unavailable."} Missing counts stay missing. No score or projection is calculated.</p>
    </header>
    {overview?.lifetime.map((group) => <section className="card" key={`lifetime-${group.platform}`}>
      <h2>Lifetime totals · {group.platform}</h2>
      <p className="muted">Posts published in the window ({group.posts}), each counted once at its latest observation. These are lifetime totals, not activity received in the window.</p>
      <table><thead><tr><th>Metric</th><th>Total</th><th>Posts with a value</th><th>Missing</th></tr></thead><tbody>
        {group.metrics.map((metric) => <tr key={metric.metric}><td>{metric.metric.replaceAll("_", " ")}</td><td>{metric.total ?? "unavailable"}</td><td>{metric.postsWithValue}</td><td>{metric.postsMissing}{metric.postsMissing > 0 ? ` (${reasons(metric.missingReasons)})` : ""}</td></tr>)}
      </tbody></table>
      <p>Weighted engagement rate (core engagements ÷ impressions): {group.weightedEngagementRate.percent === null ? "unavailable" : `${group.weightedEngagementRate.percent}% = ${group.weightedEngagementRate.numerator} ÷ ${group.weightedEngagementRate.denominatorValue}`} · {group.weightedEngagementRate.postsIncluded} posts included, {group.weightedEngagementRate.postsExcluded} excluded{group.weightedEngagementRate.postsExcluded > 0 ? ` (${reasons(group.weightedEngagementRate.excluded)})` : ""}</p>
    </section>)}
    {overview?.windowChange.map((group) => <section className="card" key={`window-${group.platform}`}>
      <h2>Change during the window · {group.platform}</h2>
      <p className="muted">Posts observed in the window ({group.posts}). A post without an observation at or before the window start is excluded, not counted from zero.</p>
      <table><thead><tr><th>Metric</th><th>Net change</th><th>Posts</th><th>Excluded</th></tr></thead><tbody>
        {group.metrics.map((metric) => <tr key={metric.metric}><td>{metric.metric.replaceAll("_", " ")}</td><td>{metric.netChange ?? "unavailable"}{metric.postsDecreased > 0 ? ` (${metric.postsDecreased} decreased)` : ""}</td><td>{metric.postsWithChange}</td><td>{reasons(metric.excluded) || "none"}</td></tr>)}
      </tbody></table>
    </section>)}
    <div className="board">
      <section className="card">
        <h2>Followers</h2>
        {!overview || overview.audience.length === 0 ? <p>No accounts yet.</p> : <ul>{overview.audience.map((item) => <li key={item.accountId}>{item.displayHandle ?? item.accountId}: {item.status === "AVAILABLE" ? `${item.net} net over ${item.elapsedHours} h (${item.start?.value} → ${item.end?.value})` : `unavailable (${(item.reason ?? "").toLowerCase().replaceAll("_", " ")})`}</li>)}</ul>}
        <p className="muted">Net change between stored observations. It does not say which post caused a follow.</p>
      </section>
      <section className="card">
        <h2>Accounts</h2>
        {accounts.length === 0 ? <p>No accounts yet.</p> : <ul>{accounts.map((account) => <li key={account.accountId}>{account.displayHandle ?? account.accountId} · {account.connectionStatus} · last automatic collection {account.lastCollectedAt ?? "none"} · last manual entry {account.lastManualEntryAt ?? "none"}</li>)}</ul>}
      </section>
    </div>
    <section className="card">
      <h2>Recent posts</h2>
      {posts.length === 0 ? <p>No posts in this scope. A chart uses the stored observation time.</p> : <ul>{posts.slice(0, 6).map((post) => <li key={post.postId}><a href={`/scopes/${scopeId}/posts/${post.postId}`}>{post.displayHandle ?? "Post"} · {post.publishedAt ?? "publication time missing"}</a></li>)}</ul>}
    </section>
  </div>;
}
