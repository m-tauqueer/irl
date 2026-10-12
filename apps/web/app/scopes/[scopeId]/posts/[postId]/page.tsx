import { apiFetch, type ScopeDetail } from "../../../../../lib/api";
import { ActionForm } from "../../../../action-form";

interface Point { observedAt: string; likes: string | null; quality: string; availability: string | null }

export default async function PostSeriesPage({ params }: { params: Promise<{ scopeId: string; postId: string }> }) {
  const { scopeId, postId } = await params;
  const scopeResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  const scope = scopeResponse.ok ? await scopeResponse.json() as ScopeDetail : undefined;
  const canEdit = scope?.role === "OWNER" || scope?.role === "ADMIN" || scope?.role === "PERSONAL_OWNER";
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts/${encodeURIComponent(postId)}/series`);
  if (!response.ok) return <main><h1>Post unavailable</h1><a href={`/scopes/${scopeId}`}>Back to the scope</a></main>;
  const points = await response.json() as Point[];
  const exact = points.filter((point) => point.quality === "EXACT" && point.likes !== null);
  const width = 320;
  const height = 120;
  const max = Math.max(...exact.map((point) => Number(point.likes)), 1);
  const coordinates = exact.map((point, index) => {
    const x = exact.length === 1 ? width / 2 : (index / (exact.length - 1)) * width;
    const y = height - (Number(point.likes) / max) * height;
    return `${x},${y}`;
  }).join(" ");
  return <main>
    <h1>Post observations</h1>
    <p>Each point is a stored observation. Gaps are not filled with zeros.</p>
    {exact.length > 1 && <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Exact likes over observation time"><polyline fill="none" stroke="currentColor" strokeWidth="2" points={coordinates} /></svg>}
    <ol>{points.map((point) => <li key={point.observedAt}>{point.observedAt}: {point.availability === "PRESENT" ? point.likes : "missing"} ({point.quality})</li>)}</ol>
    <p>Velocity uses the elapsed time between stored observations. One observation has a count and no velocity. Engagement rate uses impressions as its denominator and stays unavailable when impressions are missing. No score or projected reach is calculated.</p>
    {canEdit && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/posts/${postId}/observations`} label="Add observation">
      <label>Observed at<input name="observedAt" required placeholder="2026-10-07T10:00:00.000Z" /></label>
      <label>Likes<input name="likes" required /></label>
      <label>Key<input name="observationKey" required /></label>
    </ActionForm>}
  </main>;
}
