import { apiFetch } from "../../../../lib/api";

interface ListedPost { postId: string; displayHandle: string | null; publishedAt: string | null; deletionState: string }

export default async function PostsPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts`);
  if (!response.ok) return <main><h1>Posts unavailable</h1></main>;
  const posts = await response.json() as ListedPost[];
  return <main className="stack">
    <h1>Posts</h1>
    <section className="card">{posts.length === 0 ? <p>No posts in this scope. Add one from Accounts. A chart uses the stored observation time.</p> : <ul>{posts.map((post) => <li key={post.postId}><a href={`/scopes/${scopeId}/posts/${post.postId}`}>{post.displayHandle ?? "Post"} · {post.publishedAt ?? "publication time missing"} · {post.deletionState}</a> <code title="post_id for imports">{post.postId}</code></li>)}</ul>}</section>
  </main>;
}
