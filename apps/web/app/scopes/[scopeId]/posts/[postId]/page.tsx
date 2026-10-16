import { apiFetch, type ScopeDetail } from "../../../../../lib/api";
import { ActionForm } from "../../../../action-form";

interface Point { observedAt: string; likes: string | null; quality: string; availability: string | null; display: string | null }

export default async function PostSeriesPage({ params }: { params: Promise<{ scopeId: string; postId: string }> }) {
  const { scopeId, postId } = await params;
  const scopeResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}`);
  const scope = scopeResponse.ok ? await scopeResponse.json() as ScopeDetail : undefined;
  const canEdit = scope?.role === "OWNER" || scope?.role === "ADMIN" || scope?.role === "PERSONAL_OWNER";
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts/${encodeURIComponent(postId)}/series`);
  if (!response.ok) return <main><h1>Post unavailable</h1><a href={`/scopes/${scopeId}`}>Back to the scope</a></main>;
  const points = await response.json() as Point[];
  const analyticsResponse = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/posts/${encodeURIComponent(postId)}/analytics`);
  const facts = analyticsResponse.ok ? await analyticsResponse.json() as { velocityPerHour: number | null; velocityStatus: string; intervalHours: number | null; engagementRate: number | null; engagementRateStatus: string; denominator: string; score: null; projection: null } : undefined;
  const exact = points.filter((point) => point.quality === "EXACT" && point.likes !== null);
  const width = 320;
  const height = 120;
  const max = Math.max(...exact.map((point) => Number(point.likes)), 1);
  const times = exact.map((point) => new Date(point.observedAt).getTime());
  const earliest = Math.min(...times);
  const latest = Math.max(...times);
  const span = latest - earliest;
  const placed = exact.map((point) => {
    const x = span === 0 ? width / 2 : ((new Date(point.observedAt).getTime() - earliest) / span) * width;
    const y = height - (Number(point.likes) / max) * height;
    return { x, y, label: `${point.observedAt}: ${point.likes}` };
  });
  const coordinates = placed.map((point) => `${point.x},${point.y}`).join(" ");
  return <main>
    <h1>Post observations</h1>
    <p>Each point is a stored observation. Gaps are not filled with zeros.</p>
    <p><a href={`/scopes/${scopeId}/analyst?postId=${postId}`}>Ask AI Analyst about this post</a></p>
    {placed.length > 0 && <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Exact likes over observation time">
      {placed.length > 1 && <polyline fill="none" stroke="currentColor" strokeWidth="2" points={coordinates} />}
      {placed.map((point) => <circle key={point.label} cx={point.x} cy={point.y} r="3"><title>{point.label}</title></circle>)}
    </svg>}
    <ol>{points.map((point) => <li key={point.observedAt}>{point.observedAt}: {point.availability === "PRESENT" ? point.display ?? point.likes : "missing"} ({point.quality})</li>)}</ol>
    <p>Denominator: {facts?.denominator ?? "impressions"}. Interval hours: {facts?.intervalHours ?? "unavailable"}. Velocity: {facts?.velocityPerHour ?? facts?.velocityStatus ?? "unavailable"}. Engagement rate: {facts?.engagementRate ?? facts?.engagementRateStatus ?? "unavailable"}.</p>
    <p>One observation has a count and no velocity. A missing impressions count is not treated as zero. Score: {facts?.score === null ? "not calculated" : "not calculated"}. Projected reach: {facts?.projection === null ? "not calculated" : "not calculated"}.</p>
    {canEdit && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/posts/${postId}/observations`} label="Add observation">
      <label>Observed at<input name="observedAt" required placeholder="2026-10-07T10:00:00.000Z" /></label>
      <label>Likes<input name="likes" required /></label>
      <label>Key<input name="observationKey" required /></label>
    </ActionForm>}
  </main>;
}
