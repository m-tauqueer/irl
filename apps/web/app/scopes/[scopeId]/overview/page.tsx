import { apiFetch, type ScopeDetail } from "../../../../lib/api";

interface Totals { posts: number; lifetimeSum: number | string | null; excluded: number; weightedRate: number | null }
interface AccountHealth { accountId: string; displayHandle: string | null; connectionStatus: string; lastCollectedAt: string | null }
interface ListedPost { postId: string; displayHandle: string | null; publishedAt: string | null }

export default async function OverviewPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  if (!response.ok) return <main><h1>Overview unavailable</h1><p>Your session or membership does not allow access to this scope.</p></main>;
  const scope = await response.json() as ScopeDetail;
  const totalsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/overview`);
  const totals = totalsResponse.ok ? await totalsResponse.json() as Totals : undefined;
  const accountsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/accounts`);
  const accounts = accountsResponse.ok ? await accountsResponse.json() as AccountHealth[] : [];
  const postsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts`);
  const posts = postsResponse.ok ? await postsResponse.json() as ListedPost[] : [];
  return <main className="stack">
    <header>
      <h1>Overview</h1>
      <p className="muted">{scope.name}. Latest lifetime like counts observed in the last 7 days. A missing count stays missing.</p>
    </header>
    <div className="board">
      <section className="card">
        <h2>Likes</h2>
        <p className="metric">{totals?.lifetimeSum ?? "missing"}</p>
        <p>Posts represented: {totals ? totals.posts : "unavailable"}</p>
        <p>Weighted engagement rate: {totals?.weightedRate ?? "unavailable"}</p>
      </section>
      <section className="card">
        <h2>Accounts</h2>
        {accounts.length === 0 ? <p>No accounts yet.</p> : <ul>{accounts.map((account) => <li key={account.accountId}>{account.displayHandle ?? account.accountId} · {account.connectionStatus} · last collection {account.lastCollectedAt ?? "none"}</li>)}</ul>}
      </section>
    </div>
    <section className="card">
      <h2>Recent posts</h2>
      {posts.length === 0 ? <p>No posts in this scope. A chart uses the stored observation time.</p> : <ul>{posts.slice(0, 6).map((post) => <li key={post.postId}><a href={`/scopes/${scopeId}/posts/${post.postId}`}>{post.displayHandle ?? "Post"} · {post.publishedAt ?? "publication time missing"}</a></li>)}</ul>}
    </section>
  </main>;
}