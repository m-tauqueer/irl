import { load } from "../../../../lib/api";
import { formatUtc } from "../../../../lib/format";
import { ActionForm } from "../../../action-form";
import { Badge, Card, Notice, PageHead } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "AI Analyst" };
interface ReportRow { reportId: string; title: string | null; state: string; asOf: string; knowledgeCutoffAt: string; provider: string | null }

export default async function AnalystPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ postId?: string }> }) {
  const { scopeId } = await params;
  const { postId } = await searchParams;
  const id = encodeURIComponent(scopeId);
  const loaded = await load<{ enabled: boolean; reports: ReportRow[] }>(`/scopes/${id}/reports`);
  if (!loaded.ok) return <Unavailable code={loaded.code} title="AI Analyst" />;
  const { enabled, reports } = loaded.data;
  return <div className="stack">
    <PageHead title="AI Analyst">Written explanations of measured facts. The numbers are calculated without a model.</PageHead>
    {enabled ? <Card title="Request a report"><ActionForm endpoint={`/api/v1/scopes/${id}/reports`} label="Request report" done="Report requested."><label className="field">Post ID<input className="input" name="postId" required defaultValue={postId ?? ""} /></label></ActionForm></Card>
      : <Notice title="AI reports are off">No data is sent to a model. Every measured value, comparison and chart on the other pages works without it.{postId && <> <a href={`/scopes/${id}/posts/${encodeURIComponent(postId)}`}>Back to the post</a></>}</Notice>}
    <Card title="Stored reports">{reports.length === 0 ? <p className="muted">None in this scope.</p> : <ul className="people">{reports.map((report) => <li key={report.reportId}><div><strong>{report.title ?? "Report"}</strong><span className="muted small">Facts as of {formatUtc(report.asOf)}{report.provider ? `, written by ${report.provider}` : ""}</span></div><Badge tone={report.state === "READY" ? "good" : "neutral"}>{report.state === "READY" ? "Ready" : report.state.toLowerCase()}</Badge></li>)}</ul>}</Card>
  </div>;
}
