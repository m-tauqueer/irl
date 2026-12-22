import { load } from "../../../../lib/api";
import { formatUtc } from "../../../../lib/format";
import { ActionForm } from "../../../action-form";
import { ObservationKey } from "../../../observation-key";
import { Badge, Card, Notice, PageHead } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "AI Analyst" };
interface ReportRow { reportId: string; subject: { label: string } | null; asOf: string; provider: string | null }

export default async function AnalystPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ postId?: string }> }) {
  const { scopeId } = await params;
  const { postId } = await searchParams;
  const id = encodeURIComponent(scopeId);
  const loaded = await load<{ availability: { status: string }; reports: ReportRow[] }>(`/scopes/${id}/reports`);
  if (!loaded.ok) return <Unavailable code={loaded.code} title="AI Analyst" />;
  const { reports } = loaded.data;
  const enabled = loaded.data.availability.status !== "OFF";
  return <div className="stack">
    <PageHead title="AI Analyst">Written explanations of measured facts. The numbers are calculated without a model.</PageHead>
    {enabled ? <Card title="Request a report"><ActionForm endpoint={`/api/v1/scopes/${id}/reports`} label="Request report" done="Report requested."><label className="field">Post ID<input className="input" name="postId" required defaultValue={postId ?? ""} /></label><ObservationKey name="requestIdentity" /></ActionForm></Card>
      : <Notice title="AI reports are off">No data is sent to a model. Every measured value, comparison and chart on the other pages works without it.{postId && <> <a href={`/scopes/${id}/posts/${encodeURIComponent(postId)}`}>Back to the post</a></>}</Notice>}
    <Card title="Stored reports">{reports.length === 0 ? <p className="muted">None in this scope.</p> : <ul className="people">{reports.map((report) => <li key={report.reportId}><div><strong>{report.subject?.label ?? "Report"}</strong><span className="muted small">Facts as of {formatUtc(report.asOf)}{report.provider ? `, written by ${report.provider}` : ""}</span></div><Badge tone="good">Ready</Badge></li>)}</ul>}</Card>
  </div>;
}
