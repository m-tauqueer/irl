import { apiFetch } from "../../../../lib/api";
import { ActionForm } from "../../../action-form";

interface ReportRow { reportId: string; title: string | null; state: string; asOf: string; knowledgeCutoffAt: string; provider: string | null }

export default async function AnalystPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ postId?: string }> }) {
  const { scopeId } = await params;
  const { postId } = await searchParams;
  const response = await apiFetch(`/scopes/${encodeURIComponent(scopeId)}/reports`);
  if (!response.ok) return <main><h1>AI Analyst</h1><p>Reports are unavailable in this scope.</p></main>;
  const body = await response.json() as { enabled: boolean; reports: ReportRow[] };
  return <main className="stack">
    <h1>AI Analyst</h1>
    <section className="card">
      {body.enabled ? <p>One installation provider explains measured facts. It does not calculate them.</p> : <p>AI reports are off. Likes, velocity, and audience facts on the other pages stay available. This page does not send data to a model.</p>}
      {body.enabled && <ActionForm endpoint={`/api/v1/scopes/${scopeId}/reports`} label="Request report">
        <label>Post<input name="postId" required defaultValue={postId ?? ""} /></label>
      </ActionForm>}
    </section>
    <section className="card">
      <h2>Reports</h2>
      {body.reports.length === 0 ? <p>No stored report in this scope.</p> : <ul>{body.reports.map((report) => <li key={report.reportId}>{report.title ?? "Report"} · {report.state} · observed {report.asOf} · collected through {report.knowledgeCutoffAt} · {report.provider ?? "no provider"}</li>)}</ul>}
    </section>
  </main>;
}
